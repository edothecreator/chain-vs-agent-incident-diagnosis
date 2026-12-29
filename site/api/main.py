"""Local API for the proof website. Runs the real pipelines from ../../src (mock backend)."""
from __future__ import annotations

import csv
import json
import os
import queue
import statistics as st
import sys
import threading
import time
from datetime import datetime, timezone
from functools import lru_cache, partial
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

import agentic_workflow as aw          # noqa: E402
import chaining_baseline as cb         # noqa: E402
from evaluate import SYSTEMS, TIERS, per_seed, score, summarize  # noqa: E402
from knowledge import FAULTS, MAX_RETRIES, STEP_BUDGET, TAU  # noqa: E402
import hashlib  # noqa: E402

import batch as batches  # noqa: E402
from llm import (OLLAMA_SETTINGS, PROMPT_VERSION, RUNBOOK_APPENDIX, SIGNATURE_APPENDIX, BackendError,  # noqa: E402
                 LLMClient, RunCancelled, ollama_status)

DEFAULT_OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "qwen3:1.7b")
REAL_RUNS = ROOT / "results" / "real_model_runs.jsonl"   # kept apart from the published (simulated) results
_ACTIVE: dict[str, LLMClient] = {}
_ACTIVE_LOCK = threading.Lock()
_REAL_LOCK = threading.Lock()

app = FastAPI(title="Chaining vs bounded-agentic: proof API")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
                   allow_methods=["*"], allow_headers=["*"])


@lru_cache(maxsize=1)
def items() -> list[dict]:
    return [json.loads(l) for l in open(ROOT / "data" / "benchmark_100.jsonl", encoding="utf-8")]


def item_by_id(i: str) -> dict:
    for it in items():
        if it["id"] == i:
            return it
    raise HTTPException(404, f"unknown question {i}")


class Config(BaseModel):
    system: str = "agentic"          # chaining | agentic | agentic_no_router | agentic_no_verifier | custom
    router: bool = True
    verifier: bool = True
    guard: bool = True
    budget: int = STEP_BUDGET
    retries: int = MAX_RETRIES
    tau: float = TAU
    scale: float = 1.0               # multiplies simulated LLM error probabilities
    seed: int = 0
    backend: str = "mock"            # mock | ollama  (never silently replaced by the simulator)
    model: str = DEFAULT_OLLAMA_MODEL


def make_runner(cfg: Config):
    if cfg.system == "chaining":
        return cb.run
    if cfg.system in ("agentic", "agentic_no_router", "agentic_no_verifier"):
        flags = {"agentic": (True, True), "agentic_no_router": (False, True),
                 "agentic_no_verifier": (True, False)}[cfg.system]
        router, verifier, guard = flags[0], flags[1], True
    else:
        router, verifier, guard = cfg.router, cfg.verifier, cfg.guard
    return partial(aw.run, router=router, verifier=verifier, guard=guard,
                   budget=cfg.budget, max_retries=cfg.retries, tau=cfg.tau)


def seed_name(cfg: Config) -> str:
    """Seed key so that a custom config equal to a paper ablation reproduces the paper's runs."""
    if cfg.system != "custom":
        return cfg.system
    if not cfg.router:
        return "agentic_no_router"
    if not cfg.verifier:
        return "agentic_no_verifier"
    return "agentic"


def make_client(item: dict, cfg: Config) -> LLMClient:
    if cfg.backend not in ("mock", "ollama"):
        raise HTTPException(422, f"unsupported backend {cfg.backend}")
    c = LLMClient(backend=cfg.backend, seed_key=f"{cfg.seed}|{item['id']}|{seed_name(cfg)}")
    if cfg.backend == "ollama":
        c.model = cfg.model
    if c.mock:
        c.mock.scale = cfg.scale
    return c


def require_backend(cfg: Config) -> dict | None:
    """For real backends, verify connectivity from this API process; raise 503 instead of falling back."""
    if cfg.backend == "mock":
        return None
    st_ = ollama_status(cfg.model)
    if not (st_["reachable"] and st_["model_present"]):
        raise HTTPException(503, st_.get("error", "backend unavailable"))
    return st_


def usage_dict(c: LLMClient) -> dict:
    u = c.usage
    return {"calls": u.calls, "tokens": u.tokens, "prompt_tokens": u.prompt_tokens,
            "completion_tokens": u.completion_tokens, "latency": round(u.latency, 3),
            "llm_latency": round(u.llm_latency, 3), "tool_latency": round(u.tool_latency, 3),
            "tool_calls": u.tool_calls}


def run_one(item: dict, cfg: Config, record: bool) -> tuple[dict, LLMClient, bool]:
    c = make_client(item, cfg)
    c.record = record
    res = make_runner(cfg)(item, c)
    ok, _ = score(item, res["report"])
    return res, c, ok


@app.get("/api/backends")
def backends(model: str = DEFAULT_OLLAMA_MODEL):
    """Connectivity as seen from the API process (not from the browser)."""
    return {"mock": {"available": True, "label": "Simulated LLM"},
            "ollama": {**ollama_status(model), "label": f"Ollama · {model}"}}


@app.post("/api/run/stream")
def run_stream(item_id: str, run_id: str, cfg: Config):
    """Run one pipeline and stream its trace as server-sent events.

    Messages: {"type": "start"}, {"type": "event", "event": ...}, then exactly one terminal message:
    {"type": "result", ...} | {"type": "error", "message": ...} | {"type": "cancelled"}.
    """
    it = item_by_id(item_id)
    require_backend(cfg)
    client = make_client(it, cfg)
    runner = make_runner(cfg)
    q: queue.Queue = queue.Queue()
    client.on_event = lambda ev: q.put({"type": "event", "event": ev})
    with _ACTIVE_LOCK:
        _ACTIVE[run_id] = client
    t0 = time.perf_counter()

    def work():
        status, msg = "failed", None
        try:
            res = runner(it, client)
            ok, _ = score(it, res["report"])
            msg = {"type": "result", "id": it["id"], "system": cfg.system, "report": res["report"],
                   "trace": res["trace"], "expected": it["expected"], "passed": ok, "usage": usage_dict(client),
                   "backend": cfg.backend, "model": cfg.model if cfg.backend != "mock" else None,
                   "latency_measured": cfg.backend != "mock", "wall_s": round(time.perf_counter() - t0, 3),
                   "config": cfg.model_dump(exclude={"model"} if cfg.backend == "mock" else set())}
            status = "completed"
        except RunCancelled:
            msg, status = {"type": "cancelled"}, "cancelled"
        except BackendError as e:
            msg = {"type": "error", "message": str(e)}
        except Exception as e:  # noqa: BLE001 - surface the failure instead of hanging the stream
            msg = {"type": "error", "message": f"{type(e).__name__}: {e}"}
        finally:
            with _ACTIVE_LOCK:
                _ACTIVE.pop(run_id, None)
            if cfg.backend != "mock":
                record_real_run(it, cfg, client, status, msg, time.perf_counter() - t0)
            q.put(msg)
            q.put(None)

    threading.Thread(target=work, daemon=True).start()

    def gen():
        try:
            yield f"data: {json.dumps({'type': 'start', 'run_id': run_id, 'backend': cfg.backend})}\n\n"
            while True:
                try:
                    m = q.get(timeout=5)
                except queue.Empty:
                    yield ": keepalive\n\n"
                    continue
                if m is None:
                    break
                yield f"data: {json.dumps(m)}\n\n"
        finally:
            client.cancelled = True   # client went away: stop the pipeline at its next step

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/cancel")
def cancel(run_id: str):
    """Ask a running pipeline to stop. It stops at the next step boundary; an in-flight model call finishes first."""
    with _ACTIVE_LOCK:
        c = _ACTIVE.get(run_id)
    if c is None:
        return {"run_id": run_id, "cancelled": False, "reason": "not running"}
    c.cancelled = True
    return {"run_id": run_id, "cancelled": True}


def record_real_run(it: dict, cfg: Config, c: LLMClient, status: str, msg: dict | None, wall: float) -> None:
    rec = {"timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"), "id": it["id"], "tier": it["tier"],
           "injected_failure": it["injected_failure"], "system": cfg.system, "backend": cfg.backend, "model": cfg.model,
           "status": status, "wall_s": round(wall, 2), "prompt_version": PROMPT_VERSION, **usage_dict(c)}
    if msg and msg.get("type") == "result":
        rec.update(passed=msg["passed"], outcome=msg["report"].get("outcome"), root_cause=msg["report"].get("root_cause"),
                   remediation=msg["report"].get("remediation"))
    elif msg and msg.get("type") == "error":
        rec["error"] = msg["message"]
    with _REAL_LOCK, REAL_RUNS.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(rec) + "\n")


# ------------------------------------------------------------------ batch evaluations

class BatchConfig(BaseModel):
    label: str
    system: str                       # chaining | agentic | custom
    router: bool = True
    verifier: bool = True
    guard: bool = True
    budget: int = STEP_BUDGET
    retries: int = MAX_RETRIES
    tau: float = TAU
    scale: float = 1.0


class Plan(BaseModel):
    backend: str = "mock"
    model: str = DEFAULT_OLLAMA_MODEL
    selection: dict = {"mode": "all"}
    seed_count: int = 1
    seed_start: int = 0
    configs: list[BatchConfig] = [BatchConfig(label="Prompt chaining", system="chaining"),
                                  BatchConfig(label="Bounded-agentic", system="agentic")]
    store_traces: bool | None = None  # default: on for real backends, off for the simulator
    max_infra_retries: int = 1
    name: str | None = None


def _batch_run(it: dict, cfg: dict, seed: int, backend: str, model: str, hook):
    c = Config(**{k: v for k, v in cfg.items() if k != "label"}, seed=seed, backend=backend, model=model or DEFAULT_OLLAMA_MODEL)
    client = make_client(it, c)
    hook(client)
    res = make_runner(c)(it, client)
    ok, _ = score(it, res["report"])
    return res, client, ok


RUNNER = batches.BatchRunner(_batch_run, item_by_id, lambda m: ollama_status(m))


def _plan(p: Plan) -> dict:
    if p.backend not in ("mock", "ollama"):
        raise HTTPException(422, f"unsupported backend {p.backend}")
    if not p.configs:
        raise HTTPException(422, "choose at least one configuration")
    if len({c.label for c in p.configs}) != len(p.configs):
        raise HTTPException(422, "configuration labels must be unique")
    if not 1 <= p.seed_count <= 5:
        raise HTTPException(422, "seed_count must be between 1 and 5")
    try:
        ids = batches.select(items(), p.selection)
    except (KeyError, ValueError) as e:
        raise HTTPException(422, f"selection: {e}") from e
    seeds = list(range(p.seed_start, p.seed_start + p.seed_count))
    tiers = {t: [i for i in ids if item_by_id(i)["tier"] == t] for t in batches.TIER_ORDER}
    configs = [c.model_dump() for c in p.configs]
    real = p.backend != "mock"
    info = ollama_status(p.model) if real else None
    return {
        "name": p.name, "backend": p.backend, "model": p.model if real else None,
        "backend_label": f"Ollama · {p.model} (real LLM calls, simulated tools)" if real else "Simulated LLM (seeded)",
        "backend_status": info, "model_digest": (info or {}).get("digest"), "ollama_version": (info or {}).get("version"),
        "model_details": (info or {}).get("details"),
        "ollama_settings": OLLAMA_SETTINGS if real else None, "prompt_version": PROMPT_VERSION if real else None,
        "appendix_sha": {"signatures": hashlib.sha256(SIGNATURE_APPENDIX.encode()).hexdigest()[:12],
                         "runbook": hashlib.sha256(RUNBOOK_APPENDIX.encode()).hexdigest()[:12]} if real else None,
        "selection": p.selection, "incident_ids": ids, "incidents_by_tier": tiers, "seeds": seeds, "configs": configs,
        "total_executions": len(ids) * len(seeds) * len(configs), "sequential": True,
        "store_traces": real if p.store_traces is None else p.store_traces, "max_infra_retries": max(0, min(p.max_infra_retries, 3)),
        "scoring": "evaluate.score (outcome; for resolutions also root cause, runbook action and report schema)",
        "code_fingerprint": batches.fingerprint(),
        "estimate": batches.estimate(p.backend, p.model if real else None, configs, len(ids), len(seeds)),
    }


@app.post("/api/batch/preview")
def batch_preview(p: Plan):
    return _plan(p)


@app.post("/api/batch")
def batch_create(p: Plan):
    m = _plan(p)
    if p.backend != "mock" and not (m["backend_status"]["reachable"] and m["backend_status"]["model_present"]):
        raise HTTPException(503, m["backend_status"].get("error", "backend unavailable"))
    bid = RUNNER.create(m)
    try:
        RUNNER.start(bid)
    except RuntimeError as e:
        raise HTTPException(409, f"{e} (batch {bid} was saved and can be resumed later)") from e
    return {"batch_id": bid}


@app.post("/api/batch/{bid}/resume")
def batch_resume(bid: str):
    try:
        RUNNER.start(bid)
    except FileNotFoundError as e:
        raise HTTPException(404, f"unknown batch {bid}") from e
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    return {"batch_id": bid, "resumed": True}


@app.post("/api/batch/{bid}/cancel")
def batch_cancel(bid: str):
    return {"batch_id": bid, "cancelling": RUNNER.cancel(bid),
            "note": "stops after the current pipeline step; the run in progress is recorded as cancelled and can be resumed"}


def _batch_view(bid: str, with_runs: bool) -> dict:
    try:
        m = RUNNER.manifest(bid)
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(404, f"unknown batch {bid}") from e
    state = RUNNER.state(bid)          # read state before runs: records are appended before the state advances,
    runs = RUNNER.runs(bid)            # so a "completed" state is never paired with a partial run log
    view = {"batch_id": bid, "manifest": {k: v for k, v in m.items() if k != "code_fingerprint"} | {"code_fingerprint": m["code_fingerprint"]["combined"]},
            "state": state, "aggregates": batches.aggregate(m, runs), "attempts": len(runs)}
    if with_runs:
        view["runs"] = [{k: v for k, v in r.items() if k != "trace"} for r in runs]
    return view


@app.get("/api/batch/{bid}")
def batch_get(bid: str, runs: bool = False):
    return _batch_view(bid, runs)


@app.get("/api/batches")
def batch_list():
    out = []
    for d in sorted(batches.BATCHES.glob("*/manifest.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            v = _batch_view(d.parent.name, False)
        except HTTPException:
            continue
        m = v["manifest"]
        out.append({"batch_id": v["batch_id"], "backend": m["backend"], "model": m.get("model"), "created_at": m["created_at"],
                    "incidents": len(m["incident_ids"]), "seeds": m["seeds"], "configs": [c["label"] for c in m["configs"]],
                    "total_executions": m["total_executions"], "state": v["state"], "aggregates": v["aggregates"]})
    return {"batches": out, "active": RUNNER.active["id"] if RUNNER.active else None}


@app.get("/api/real-runs")
def real_runs():
    runs = [json.loads(l) for l in REAL_RUNS.read_text(encoding="utf-8").splitlines() if l.strip()] if REAL_RUNS.exists() else []
    return {"runs": runs, "prompt_version": PROMPT_VERSION}


@app.get("/api/benchmark")
def benchmark():
    return {"items": items(), "tiers": TIERS,
            "defaults": {"budget": STEP_BUDGET, "retries": MAX_RETRIES, "tau": TAU},
            "faults": {f: {"signals": v["signals"], "remediation": v["remediation"]} for f, v in FAULTS.items()}}


@app.post("/api/run")
def run(item_id: str, cfg: Config):
    it = item_by_id(item_id)
    res, c, ok = run_one(it, cfg, True)
    u = c.usage
    return {"id": it["id"], "system": cfg.system, "events": c.events, "report": res["report"],
            "trace": res["trace"], "expected": it["expected"], "passed": ok,
            "usage": {"calls": u.calls, "tokens": u.tokens, "prompt_tokens": u.prompt_tokens,
                      "completion_tokens": u.completion_tokens, "latency": round(u.latency, 3),
                      "tool_calls": u.tool_calls}}


class Sweep(Config):
    seeds: int = 3


def aggregate(rows: list[dict]) -> dict:
    n = len(rows)
    rec = [r for r in rows if r["tier"] in ("ambiguous", "edge_failure")]
    by_tier = {t: round(100 * st.mean(r["passed"] for r in rows if r["tier"] == t), 1) for t in TIERS}
    return {"runs": n, "pass_rate": round(100 * st.mean(r["passed"] for r in rows), 1),
            "recovery_rate": round(100 * st.mean(r["passed"] for r in rec), 1),
            "by_tier": by_tier,
            "latency_s": round(st.mean(r["latency"] for r in rows), 2),
            "tokens": round(st.mean(r["tokens"] for r in rows)),
            "llm_calls": round(st.mean(r["calls"] for r in rows), 2),
            "tokens_by_tier": {t: round(st.mean(r["tokens"] for r in rows if r["tier"] == t)) for t in TIERS},
            "latency_by_tier": {t: round(st.mean(r["latency"] for r in rows if r["tier"] == t), 2) for t in TIERS}}


def sweep_rows(cfg: Sweep) -> list[dict]:
    rows = []
    for s in range(cfg.seeds):
        c2 = cfg.model_copy(update={"seed": s})
        for it in items():
            res, c, ok = run_one(it, c2, False)
            rows.append({"passed": int(ok), "tier": it["tier"], "latency": c.usage.latency,
                         "tokens": c.usage.tokens, "calls": c.usage.calls})
    return rows


@app.post("/api/sweep")
def sweep(cfg: Sweep):
    if cfg.backend != "mock":
        raise HTTPException(422, "sweeps run on the simulated LLM only (110 questions x seeds)")
    cfg.seeds = max(1, min(cfg.seeds, 5))
    return aggregate(sweep_rows(cfg))


@app.get("/api/results")
def results():
    out = {"summary": json.loads((ROOT / "results" / "summary_metrics.json").read_text(encoding="utf-8"))}
    sp = ROOT / "results" / "sensitivity.json"
    out["sensitivity"] = json.loads(sp.read_text(encoding="utf-8")) if sp.exists() else {}
    return out


@lru_cache(maxsize=1)
def csv_rows() -> list[dict]:
    with open(ROOT / "results" / "benchmark_results.csv", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


@app.get("/api/rows")
def rows():
    return {"rows": csv_rows()}


@app.get("/api/reconcile")
def reconcile(recompute: bool = False):
    """Compare CSV-derived and (optionally) freshly recomputed pass rates with summary_metrics.json."""
    summ = json.loads((ROOT / "results" / "summary_metrics.json").read_text(encoding="utf-8"))
    raw = [{"system": r["system"], "seed": int(r["seed"]), "passed": int(r["passed"]), "tier": r["tier"],
            "tokens": int(r["tokens"])} for r in csv_rows()]
    out = []
    for name in SYSTEMS:
        R = [r for r in raw if r["system"] == name]
        csv_pass = per_seed(R, lambda r: True)[0]
        row = {"system": name, "summary": summ["systems"][name]["pass_rate"]["mean"], "from_csv": csv_pass,
               "csv_matches": abs(csv_pass - summ["systems"][name]["pass_rate"]["mean"]) < 0.01}
        if recompute:
            vals = []
            for sd in range(summ["n_seeds"]):
                rr = [int(run_one(it, Config(system=name, seed=sd), False)[2]) for it in items()]
                vals.append(100 * st.mean(rr))
            row["recomputed"] = round(st.mean(vals), 2)
            row["recompute_matches"] = abs(row["recomputed"] - row["summary"]) < 0.01
        out.append(row)
    return {"systems": out, "n_rows": len(raw)}
