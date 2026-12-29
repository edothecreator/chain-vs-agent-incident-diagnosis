"""Batch evaluations: incident selection, run plans, sequential execution with incremental saving.

Each batch lives in results/batches/<id>/:
  manifest.json  written before the first run: plan, selected IDs, configurations, model settings, code fingerprint
  runs.jsonl     one line per attempt, appended and flushed as soon as the attempt ends
  state.json     progress (rewritten after every attempt)

Statuses of an attempt: completed (evaluated), infra_error (backend/infrastructure failure, not a task failure),
cancelled (stopped by the user). Only completed attempts are scored. Infrastructure errors are retried up to
max_infra_retries times; every attempt is kept. Task failures are never retried.
"""
from __future__ import annotations

import hashlib
import json
import os
import random
import re
import statistics as st
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BATCHES = ROOT / "results" / "batches"
TIER_ORDER = ["simple_linear", "multi_step", "ambiguous", "edge_failure"]
FINGERPRINT_FILES = sorted([*(ROOT / "src").glob("*.py"), *(ROOT / "site" / "api").glob("*.py"), ROOT / "data" / "benchmark_100.jsonl"])


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def fingerprint() -> dict:
    files = {str(p.relative_to(ROOT)).replace("\\", "/"): hashlib.sha256(p.read_bytes()).hexdigest()[:16] for p in FINGERPRINT_FILES}
    combined = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:16]
    return {"combined": combined, "files": files}


# ------------------------------------------------------------------ selection

def select(items: list[dict], spec: dict) -> list[str]:
    """Deterministic incident selection. Returns IDs in benchmark order."""
    ids = [i["id"] for i in items]
    order = {q: k for k, q in enumerate(ids)}
    mode = spec.get("mode", "all")
    if mode == "all":
        out = ids
    elif mode == "random":
        n = int(spec["n"])
        if not 1 <= n <= len(ids):
            raise ValueError(f"n must be between 1 and {len(ids)}")
        out = random.Random(int(spec["sampling_seed"])).sample(ids, n)
    elif mode == "range":
        a, b = spec["start"], spec["end"]
        if a not in order or b not in order:
            raise ValueError("range bounds must be benchmark IDs")
        lo, hi = sorted((order[a], order[b]))
        out = ids[lo:hi + 1]
    elif mode == "ids":
        raw = spec["ids"] if isinstance(spec["ids"], list) else re.split(r"[\s,;]+", spec["ids"])
        want = [x.strip().upper() for x in raw if x.strip()]
        bad = [x for x in want if x not in order]
        if bad:
            raise ValueError(f"unknown IDs: {', '.join(bad[:10])}")
        if not want:
            raise ValueError("no IDs given")
        out = list(dict.fromkeys(want))
    elif mode == "balanced":
        k = int(spec["per_tier"])
        rng = random.Random(int(spec["sampling_seed"]))
        out = []
        for tier in TIER_ORDER:                      # fixed tier order, one RNG: reproducible
            pool = [i["id"] for i in items if i["tier"] == tier]
            if not 1 <= k <= len(pool):
                raise ValueError(f"per_tier must be between 1 and {len(pool)} for {tier}")
            out += rng.sample(pool, k)
    else:
        raise ValueError(f"unknown selection mode {mode}")
    return sorted(set(out), key=order.get)


# ------------------------------------------------------------------ estimates

def _wall_samples(backend: str, model: str | None) -> dict[str, list[float]]:
    """Measured end-to-end seconds per pipeline family, from saved runs of the same backend (and model)."""
    out: dict[str, list[float]] = {"chaining": [], "agentic": []}
    fam = lambda s: "chaining" if s == "chaining" else "agentic"  # noqa: E731
    if backend == "mock":
        import csv
        with open(ROOT / "results" / "benchmark_results.csv", encoding="utf-8") as fh:
            for r in csv.DictReader(fh):
                out[fam(r["system"])].append(float(r["wall_s"]))
        return out
    real = ROOT / "results" / "real_model_runs.jsonl"
    if real.exists():
        for l in real.read_text(encoding="utf-8").splitlines():
            r = json.loads(l)
            if r.get("status") == "completed" and r.get("model") == model and r.get("prompt_version", 1) >= 2:
                out[fam(r["system"])].append(float(r["wall_s"]))
    for d in BATCHES.glob("*/runs.jsonl"):
        for l in d.read_text(encoding="utf-8").splitlines():
            r = json.loads(l)
            if r.get("status") == "completed" and r.get("backend") == backend and r.get("model") == model:
                out[fam(r["config"]["system"])].append(float(r["wall_s"]))
    return out


def estimate(backend: str, model: str | None, configs: list[dict], n_items: int, n_seeds: int) -> dict:
    samples = _wall_samples(backend, model)
    parts, total, unknown = [], 0.0, []
    for c in configs:
        fam = "chaining" if c["system"] == "chaining" else "agentic"
        xs = samples[fam]
        runs = n_items * n_seeds
        if xs:
            m = st.mean(xs)
            parts.append({"config": c["label"], "runs": runs, "mean_s": round(m, 3), "basis_runs": len(xs)})
            total += m * runs
        else:
            parts.append({"config": c["label"], "runs": runs, "mean_s": None, "basis_runs": 0})
            unknown.append(c["label"])
    return {"approximate": True, "total_s": None if unknown else round(total, 1), "partial_s": round(total, 1),
            "unknown_for": unknown, "parts": parts,
            "basis": "published CSV wall-clock of simulated runs" if backend == "mock"
            else f"mean wall-clock of earlier completed {model} runs (arena and batches, current prompts)"}


# ------------------------------------------------------------------ verdicts and aggregates

def verdict(expected: dict, report: dict, passed: bool) -> str:
    if passed:
        return "correct_escalation" if expected["outcome"] == "escalate" else "correct_resolution"
    return "incorrect_escalation" if report.get("outcome") == "escalate" else "incorrect_resolution"


def final_attempts(runs: list[dict]) -> dict[str, dict]:
    """Latest attempt per run key."""
    out: dict[str, dict] = {}
    for r in runs:
        if r["key"] not in out or r["attempt"] >= out[r["key"]]["attempt"]:
            out[r["key"]] = r
    return out


def aggregate(manifest: dict, runs: list[dict]) -> list[dict]:
    fin = final_attempts(runs)
    res = []
    for c in manifest["configs"]:
        rs = [r for r in fin.values() if r["config"]["label"] == c["label"]]
        done = [r for r in rs if r["status"] == "completed"]
        mean = lambda f: round(st.mean(f(r) for r in done), 3) if done else None  # noqa: E731
        res.append({
            "config": c["label"], "system": c["system"], "planned": len(manifest["incident_ids"]) * len(manifest["seeds"]),
            "attempted": len(rs), "completed": len(done),
            "infra_errors": sum(r["status"] == "infra_error" for r in rs), "cancelled": sum(r["status"] == "cancelled" for r in rs),
            "infra_attempts": sum(1 for r in runs if r["config"]["label"] == c["label"] and r["status"] == "infra_error"),
            "passed": sum(r["passed"] for r in done),
            "pass_rate": round(100 * sum(r["passed"] for r in done) / len(done), 1) if done else None,
            "by_tier": {t: {"passed": sum(r["passed"] for r in done if r["tier"] == t), "n": sum(r["tier"] == t for r in done)} for t in TIER_ORDER},
            "verdicts": {v: sum(r["verdict"] == v for r in done) for v in ("correct_resolution", "correct_escalation", "incorrect_resolution", "incorrect_escalation")},
            "mean_tokens": mean(lambda r: r["usage"]["tokens"]), "mean_llm_calls": mean(lambda r: r["usage"]["calls"]),
            "mean_tool_calls": mean(lambda r: r["usage"]["tool_calls"]), "mean_llm_s": mean(lambda r: r["usage"]["llm_latency"]),
            "mean_wall_s": mean(lambda r: r["wall_s"]),
        })
    return res


# ------------------------------------------------------------------ runner

class BatchRunner:
    def __init__(self, run_fn, item_by_id, backend_info):
        """run_fn(item, cfg_dict, seed, backend, model, client_hook) -> (res, client, passed)."""
        self.run_fn, self.item_by_id, self.backend_info = run_fn, item_by_id, backend_info
        self.lock = threading.Lock()
        self.flock = threading.RLock()       # state.json is read and replaced from different threads
        self.active: dict | None = None     # {"id", "cancel": bool, "client": LLMClient | None, "thread"}

    # -------- files
    @staticmethod
    def dir(bid: str) -> Path:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", bid):
            raise ValueError("bad batch id")
        return BATCHES / bid

    def manifest(self, bid: str) -> dict:
        return json.loads((self.dir(bid) / "manifest.json").read_text(encoding="utf-8"))

    def runs(self, bid: str) -> list[dict]:
        p = self.dir(bid) / "runs.jsonl"
        return [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()] if p.exists() else []

    @staticmethod
    def _retry(fn, tries: int = 20):
        for k in range(tries):          # Windows: another process (indexer, antivirus) may hold the file briefly
            try:
                return fn()
            except PermissionError:
                if k == tries - 1:
                    raise
                time.sleep(0.05)

    def state(self, bid: str) -> dict:
        p = self.dir(bid) / "state.json"
        with self.flock:
            s = self._retry(lambda: json.loads(p.read_text(encoding="utf-8"))) if p.exists() else {"status": "planned"}
        if s.get("status") == "running" and not (self.active and self.active["id"] == bid):
            s["status"] = "interrupted"          # the API restarted while this batch was running
        return s

    def _write_state(self, bid: str, **kw) -> None:
        p = self.dir(bid) / "state.json"
        with self.flock:
            s = self._retry(lambda: json.loads(p.read_text(encoding="utf-8"))) if p.exists() else {}
            s.update(kw, updated_at=now())
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps(s, indent=1), encoding="utf-8")
            self._retry(lambda: os.replace(tmp, p))

    def _append(self, bid: str, rec: dict) -> None:
        with open(self.dir(bid) / "runs.jsonl", "a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec) + "\n")
            fh.flush()
            os.fsync(fh.fileno())

    # -------- lifecycle
    def create(self, manifest: dict) -> str:
        base = re.sub(r"[^A-Za-z0-9_.-]+", "-", manifest.get("name") or "batch").strip("-") or "batch"
        bid = base if manifest.get("name") and not (BATCHES / base).exists() else f"{base}-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
        d = BATCHES / bid
        d.mkdir(parents=True, exist_ok=False)
        manifest = {**manifest, "batch_id": bid, "created_at": now()}
        (d / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")   # before any run
        self._write_state(bid, status="planned", done=0, total=manifest["total_executions"])
        return bid

    def start(self, bid: str) -> None:
        with self.lock:
            if self.active:
                raise RuntimeError(f"batch {self.active['id']} is still running; batches run one at a time")
            m = self.manifest(bid)
            fp = fingerprint()["combined"]
            if fp != m["code_fingerprint"]["combined"]:
                raise RuntimeError(f"code or benchmark changed since the batch was planned ({m['code_fingerprint']['combined']} -> {fp}); "
                                   "start a new batch instead of mixing versions")
            if m["backend"] != "mock":
                info = self.backend_info(m["model"])
                if not (info.get("reachable") and info.get("model_present")):
                    raise RuntimeError(info.get("error", "backend unavailable"))
                if info.get("digest") and m.get("model_digest") and info["digest"] != m["model_digest"]:
                    raise RuntimeError("the Ollama model digest changed since the batch was planned")
            self.active = {"id": bid, "cancel": False, "client": None}
            self.active["thread"] = threading.Thread(target=self._work, args=(bid,), daemon=True)
            self._write_state(bid, status="running", started_at=self.state(bid).get("started_at") or now(), resumed_at=now(), error=None)
            self.active["thread"].start()

    def cancel(self, bid: str) -> bool:
        a = self.active
        if not a or a["id"] != bid:
            return False
        a["cancel"] = True
        if a["client"] is not None:
            a["client"].cancelled = True      # stops the current pipeline at its next step
        return True

    def _work(self, bid: str) -> None:
        m = self.manifest(bid)
        status = "completed"
        try:
            fin = final_attempts(self.runs(bid))
            plan = [(s, q, c) for s in m["seeds"] for q in m["incident_ids"] for c in m["configs"]]
            done = sum(1 for s, q, c in plan if fin.get(f"{s}|{q}|{c['label']}", {}).get("status") == "completed")
            self._write_state(bid, done=done, total=len(plan))
            for s, q, c in plan:
                key = f"{s}|{q}|{c['label']}"
                prev = fin.get(key)
                if prev and prev["status"] == "completed":
                    continue
                if self.active["cancel"]:
                    status = "cancelled"
                    break
                attempt = (prev["attempt"] if prev else 0)
                retries_left = m["max_infra_retries"]
                while True:
                    attempt += 1
                    self._write_state(bid, current={"seed": s, "id": q, "config": c["label"], "attempt": attempt})
                    rec = self._attempt(m, s, q, c, attempt)
                    self._append(bid, rec)
                    if rec["status"] == "infra_error" and retries_left > 0 and not self.active["cancel"]:
                        retries_left -= 1
                        time.sleep(2)
                        continue
                    break
                if rec["status"] == "completed":
                    done += 1
                self._write_state(bid, done=done, current=None)
                if rec["status"] == "cancelled":
                    status = "cancelled"
                    break
        except Exception as e:  # noqa: BLE001 - keep the batch resumable and say why it stopped
            status = "failed"
            self._write_state(bid, error=f"{type(e).__name__}: {e}")
        finally:
            self._write_state(bid, status=status, current=None, finished_at=now())
            with self.lock:
                self.active = None

    def _attempt(self, m: dict, seed: int, qid: str, cfg: dict, attempt: int) -> dict:
        from llm import BackendError, RunCancelled
        it = self.item_by_id(qid)
        base = {"batch_id": m["batch_id"], "key": f"{seed}|{qid}|{cfg['label']}", "attempt": attempt, "seed": seed, "id": qid,
                "tier": it["tier"], "injected_failure": it["injected_failure"], "config": cfg, "backend": m["backend"],
                "model": m["model"], "started_at": now(), "expected": it["expected"]}
        t0 = time.perf_counter()

        def hook(client):
            self.active["client"] = client
            client.record = bool(m["store_traces"])
        try:
            res, client, passed = self.run_fn(it, cfg, seed, m["backend"], m["model"], hook)
            u = client.usage
            rec = {**base, "status": "completed", "passed": bool(passed), "verdict": verdict(it["expected"], res["report"], passed),
                   "report": res["report"], "trace_summary": res["trace"]}
        except RunCancelled:
            rec, u, client = {**base, "status": "cancelled"}, None, self.active.get("client")
        except BackendError as e:
            rec, u, client = {**base, "status": "infra_error", "error": str(e)}, None, self.active.get("client")
        except Exception as e:  # noqa: BLE001 - recorded as infrastructure failure, never silently dropped
            rec, u, client = {**base, "status": "infra_error", "error": f"{type(e).__name__}: {e}"}, None, self.active.get("client")
        u = u or (client.usage if client else None)
        if u is not None:
            rec["usage"] = {"calls": u.calls, "tokens": u.tokens, "prompt_tokens": u.prompt_tokens, "completion_tokens": u.completion_tokens,
                            "llm_latency": round(u.llm_latency, 3), "tool_latency": round(u.tool_latency, 3), "tool_calls": u.tool_calls,
                            "latency_measured": m["backend"] != "mock"}
        if client is not None and m["store_traces"]:
            rec["trace"] = client.events
        rec["wall_s"] = round(time.perf_counter() - t0, 3)
        rec["finished_at"] = now()
        self.active["client"] = None
        return rec
