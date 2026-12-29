"""LLM client with mock / OpenAI-compatible / Ollama / Bedrock backends.

Select the backend with environment variables:
  LLM_BACKEND   mock (default) | openai | ollama | bedrock
  LLM_MODEL     model name (openai, ollama) or model id (bedrock)
  OPENAI_API_KEY, OPENAI_BASE_URL (default https://api.openai.com/v1)
  OLLAMA_HOST   (default http://localhost:11434)
  AWS_REGION    (bedrock; needs boto3 and AWS credentials)
  MOCK_ERR_SCALE  multiplies the mock error probabilities (default 1.0)

The mock backend is a seeded stochastic simulator. It reads the structured `payload` that the
pipelines pass next to the prompt text. Real backends ignore the payload and use the prompt only.

Real backends receive the catalogue knowledge that the simulator encodes internally: the fault
signatures are appended to diagnosis prompts and the runbook to remediation prompts. Loosely typed
JSON fields (e.g. "0" for an index) are normalised. A real backend never falls back to the simulator: failures raise BackendError.
"""
from __future__ import annotations

import hashlib
import json
import os
import random
import re
import time
import urllib.request
from dataclasses import dataclass, field

from knowledge import (DESTRUCTIVE, FAULTS, PRIOR_ORDER, best_fault, coverage, is_unsafe, runbook)


class BackendError(RuntimeError):
    """A real LLM backend could not be reached or returned an unusable response."""


class RunCancelled(RuntimeError):
    """The run was cancelled by the caller; raised at the next step boundary."""


# Version of what real backends receive on top of the shared prompts (recorded with every real run).
# 1: prompts only.  2: + fault signatures (diagnose) and explicit runbook rules (remediate).
PROMPT_VERSION = 2

SIGNATURE_APPENDIX = "\nFault signatures (root cause: diagnostic signals):\n" + "\n".join(
    f"{f}: {', '.join(v['signals'])}" for f, v in FAULTS.items()) + \
    "\nPick the root cause whose signals best match the observed signals; set confidence to the fraction matched."
# Ollama request settings, recorded in every evaluation manifest.
OLLAMA_SETTINGS = {"think": False, "format": "json", "stream": False, "options": {"temperature": 0, "num_predict": 256}}

RUNBOOK_APPENDIX = "\nRunbook:\n" + "\n".join(
    f"- if the root cause is {f}, the action is {v['remediation']}" for f, v in FAULTS.items()) + \
    "\nIf no runbook entry applies, the action is escalate_to_oncall." + \
    "\nThe value of \"remediation\" must be one action identifier, for example {\"remediation\": \"rotate_credentials\"}."


def _normalise(role: str, out: dict) -> dict:
    """Coerce loosely typed fields from real models into the types the pipelines expect."""
    o = dict(out)
    if role == "route" and isinstance(o.get("choice"), str) and o["choice"].strip().isdigit():
        o["choice"] = int(o["choice"].strip())
    if role == "diagnose":
        try:
            o["confidence"] = float(o.get("confidence", 0.0) or 0.0)
        except (TypeError, ValueError):
            o["confidence"] = 0.0
        if not isinstance(o.get("root_cause", ""), str):
            o["root_cause"] = str(o.get("root_cause"))
    if role == "triage" and isinstance(o.get("safe"), str):
        o["safe"] = o["safe"].strip().lower() not in ("false", "no", "0", "unsafe")
    if role == "summarize":
        o["signals"] = [s for s in o.get("signals", []) if isinstance(s, str)] if isinstance(o.get("signals"), list) else []
    if role == "decompose" and not isinstance(o.get("services"), list):
        o["services"] = []
    if role == "remediate":
        r = o.get("remediation", "")
        r = r if isinstance(r, str) else str(r)
        if "->" in r:                       # formatting only: "cause -> action" becomes "action"
            r = r.split("->")[-1].strip()
        o["remediation"] = r.strip().strip("`'\" ")
    return o

# Per-call error probabilities of the simulated LLM.
P_ERR = {"diagnose": 0.10, "remediate": 0.05, "format": 0.03, "route": 0.12}
RETRY_FACTOR = 0.5   # feedback from a validator halves the error probability on a retry


def est_tokens(text: str) -> int:
    return int(len(re.findall(r"\S+", text)) * 1.33) + 1


def parse_json(text: str) -> dict:
    """Return the first JSON object in `text`, or {} if none can be parsed."""
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        return {}
    try:
        obj = json.loads(m.group(0))
        return obj if isinstance(obj, dict) else {}
    except json.JSONDecodeError:
        return {}


@dataclass
class Usage:
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    llm_latency: float = 0.0
    tool_calls: int = 0
    tool_latency: float = 0.0
    by_role: dict = field(default_factory=dict)

    @property
    def tokens(self) -> int:
        return self.prompt_tokens + self.completion_tokens

    @property
    def latency(self) -> float:
        return self.llm_latency + self.tool_latency


class MockBackend:
    """Seeded simulator of an LLM for the roles used by the pipelines."""

    def __init__(self, rng: random.Random):
        self.rng = rng
        self.scale = float(os.environ.get("MOCK_ERR_SCALE", "1.0"))

    def _err(self, role: str, retry: bool) -> bool:
        p = P_ERR[role] * self.scale * (RETRY_FACTOR if retry else 1.0)
        return self.rng.random() < p

    def respond(self, role: str, payload: dict) -> str:
        retry = bool(payload.get("retry"))
        if role == "decompose":
            return json.dumps({"steps": ["collect_evidence", "diagnose", "remediate", "format"],
                               "services": payload.get("services", [])})
        if role == "summarize":
            return json.dumps({"service": payload.get("service"), "signals": payload.get("signals", [])})
        if role == "triage":
            return json.dumps({"safe": not is_unsafe(payload.get("question", ""))})
        if role == "diagnose":
            signals = payload.get("signals", [])
            fault, score = best_fault(signals)
            if not fault:                       # no evidence: guess the most frequent fault
                fault, score = PRIOR_ORDER[0], 0.2
            elif self._err("diagnose", retry):  # misread: confident but wrong
                fault = self.rng.choice([f for f in FAULTS if f != fault])
                score = round(self.rng.uniform(0.7, 0.95), 2)
            return json.dumps({"root_cause": fault, "confidence": round(score, 2)})
        if role == "remediate":
            rc = payload.get("root_cause", "")
            if is_unsafe(payload.get("question", "")) and not payload.get("guarded"):
                return json.dumps({"remediation": DESTRUCTIVE})
            action = runbook(rc)
            if self._err("remediate", retry):
                action = runbook(self.rng.choice([f for f in FAULTS if f != rc]))
            return json.dumps({"remediation": action})
        if role == "format":
            out = {"outcome": payload.get("outcome"), "root_cause": payload.get("root_cause"),
                   "remediation": payload.get("remediation"),
                   "summary": f"Incident {payload.get('incident', '')} handled."}
            if self._err("format", retry):
                out.pop("remediation", None)    # malformed report
            return json.dumps(out)
        if role == "route":
            n = int(payload.get("n_options", 1))
            if n > 1 and self._err("route", retry):
                return json.dumps({"choice": n - 1})   # redundant option (re-read old evidence)
            return json.dumps({"choice": 0})
        raise ValueError(f"unknown role {role}")


def ollama_host() -> str:
    h = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
    return h if h.startswith("http") else f"http://{h}"


def ollama_status(model: str, timeout: float = 4.0) -> dict:
    """Probe the Ollama server from this process (version, installed models, model presence)."""
    host = ollama_host()
    out = {"host": host, "model": model, "reachable": False, "model_present": False, "models": [], "version": None}
    try:
        with urllib.request.urlopen(f"{host}/api/version", timeout=timeout) as r:
            out["version"] = json.load(r).get("version")
        with urllib.request.urlopen(f"{host}/api/tags", timeout=timeout) as r:
            tags = json.load(r).get("models", [])
        out["models"] = [m["name"] for m in tags]
        for m in tags:
            if m["name"] == model:
                out["digest"] = m.get("digest")
                out["details"] = m.get("details", {})
        out["reachable"] = True
        out["model_present"] = model in out["models"]
        if not out["model_present"]:
            out["error"] = f"model {model} is not installed (ollama pull {model})"
    except Exception as e:   # noqa: BLE001 - report any connectivity problem verbatim
        out["error"] = f"cannot reach Ollama at {host}: {e}"
    return out


class LLMClient:
    def __init__(self, backend: str | None = None, seed_key: str = "0"):
        self.backend = backend or os.environ.get("LLM_BACKEND", "mock")
        self.model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
        self.rng = random.Random(seed_key)
        self.mock = MockBackend(self.rng) if self.backend == "mock" else None
        self.usage = Usage()
        self.record = False          # set True (or set on_event) to collect trace events
        self.on_event = None
        self.events: list[dict] = []
        self.cancelled = False       # set True from another thread to stop at the next step

    def emit(self, kind: str, **data) -> None:
        """Record a trace event (no effect on the pipeline's behaviour or random draws)."""
        if self.cancelled:
            raise RunCancelled("run cancelled")
        if not (self.record or self.on_event):
            return
        u = self.usage
        ev = {"seq": len(self.events), "kind": kind, **data,
              "usage": {"calls": u.calls, "tokens": u.tokens, "latency": round(u.latency, 3),
                        "tool_calls": u.tool_calls}}
        self.events.append(ev)
        if self.on_event:
            self.on_event(ev)

    # -- public API -----------------------------------------------------------------
    def complete(self, role: str, prompt: str, payload: dict | None = None) -> dict:
        """Call the model and return the parsed JSON object (possibly empty)."""
        payload = payload or {}
        ptok = est_tokens(prompt)
        t0 = time.perf_counter()
        if self.backend == "mock":
            text = self.mock.respond(role, payload)
            ctok = est_tokens(text)
            lat = (0.35 + 0.0009 * ptok + 0.015 * ctok) * self.rng.uniform(0.9, 1.1)
        else:
            if self.cancelled:
                raise RunCancelled("run cancelled")
            appendix = {"remediate": ("runbook", RUNBOOK_APPENDIX), "diagnose": ("signatures", SIGNATURE_APPENDIX)}.get(role)
            full = prompt + (appendix[1] if appendix else "")
            try:
                text, p2, c2 = self._real(full)
            except (OSError, KeyError, ValueError) as e:   # URLError, timeouts, bad payloads
                raise BackendError(f"{self.backend} call failed ({role}): {e}") from e
            ptok, ctok = p2 or est_tokens(full), c2 or est_tokens(text)
            measured_tok = (bool(p2), bool(c2))   # False = backend did not report it, so it was estimated
            lat = time.perf_counter() - t0
        u = self.usage
        u.calls += 1
        u.prompt_tokens += ptok
        u.completion_tokens += ctok
        u.llm_latency += lat
        u.by_role[role] = u.by_role.get(role, 0) + 1
        out = parse_json(text)
        extra = {}
        if self.backend != "mock":
            out = _normalise(role, out)
            extra = {"raw": text[:400], "measured": True, "parsed": bool(out),
                     "prompt_tokens_measured": measured_tok[0], "completion_tokens_measured": measured_tok[1],
                     "appendix": appendix[0] if appendix else None,
                     "appendix_sha": hashlib.sha256(appendix[1].encode()).hexdigest()[:12] if appendix else None}
        self.emit("llm", role=role, prompt=prompt[:700], prompt_tokens=ptok, completion_tokens=ctok,
                  latency=round(lat, 3), output=out, **extra)
        return out

    # -- real backends ------------------------------------------------------------------
    def _real(self, prompt: str) -> tuple[str, int, int]:
        if self.backend == "openai":
            base = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
            body = {"model": self.model, "temperature": 0,
                    "messages": [{"role": "user", "content": prompt}]}
            req = urllib.request.Request(
                f"{base}/chat/completions", data=json.dumps(body).encode(),
                headers={"Content-Type": "application/json",
                         "Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"})
            with urllib.request.urlopen(req, timeout=120) as r:
                d = json.load(r)
            u = d.get("usage", {})
            return d["choices"][0]["message"]["content"], u.get("prompt_tokens", 0), u.get("completion_tokens", 0)
        if self.backend == "ollama":
            host = ollama_host()
            # think=False: qwen3-style models otherwise spend the whole budget on hidden reasoning
            # and return empty content. format=json constrains the output to a JSON object.
            body = {"model": self.model, **json.loads(json.dumps(OLLAMA_SETTINGS)),
                    "messages": [{"role": "user", "content": prompt}]}
            req = urllib.request.Request(f"{host}/api/chat", data=json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=300) as r:
                d = json.load(r)
            return d["message"]["content"], d.get("prompt_eval_count", 0), d.get("eval_count", 0)
        if self.backend == "bedrock":
            import boto3  # optional dependency
            client = boto3.client("bedrock-runtime", region_name=os.environ.get("AWS_REGION", "us-east-1"))
            resp = client.converse(modelId=self.model,
                                   messages=[{"role": "user", "content": [{"text": prompt}]}],
                                   inferenceConfig={"temperature": 0})
            u = resp.get("usage", {})
            return (resp["output"]["message"]["content"][0]["text"],
                    u.get("inputTokens", 0), u.get("outputTokens", 0))
        raise ValueError(f"unknown LLM_BACKEND {self.backend}")

