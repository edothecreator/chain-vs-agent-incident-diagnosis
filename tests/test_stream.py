"""Streaming, cancellation and real-backend checks for the site API.

python tests/test_stream.py            # mock checks only
python tests/test_stream.py --ollama   # also calls the local Ollama model (needs `ollama serve` + qwen3:1.7b)
"""
import json
import sys
import threading
import time
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "site" / "api"))
from fastapi.testclient import TestClient  # noqa: E402
import main as api  # noqa: E402

c = TestClient(api.app)
fails = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""), flush=True)
    if not cond:
        fails.append(name)


def stream(item, body, run_id):
    msgs = []
    with c.stream("POST", f"/api/run/stream?item_id={item}&run_id={run_id}", json=body) as r:
        if r.status_code != 200:
            return r.status_code, [json.loads(r.read())]
        for line in r.iter_lines():
            if line.startswith("data: "):
                msgs.append(json.loads(line[6:]))
    return 200, msgs


def terminal(msgs):
    t = [m for m in msgs if m["type"] in ("result", "error", "cancelled")]
    return t


# --- mock streaming equals the non-streaming endpoint
for sysname in ("chaining", "agentic"):
    code, m = stream("Q040", {"system": sysname}, f"m-{sysname}")
    t = terminal(m)
    ref = c.post("/api/run?item_id=Q040", json={"system": sysname}).json()
    ev = [x["event"] for x in m if x["type"] == "event"]
    check(f"mock stream {sysname}: start + events + exactly one terminal result",
          code == 200 and m[0]["type"] == "start" and len(t) == 1 and t[0]["type"] == "result" and m[-1] is t[0])
    check(f"mock stream {sysname}: identical to /api/run (events, tokens, pass)",
          len(ev) == len(ref["events"]) and t[0]["usage"]["tokens"] == ref["usage"]["tokens"] and t[0]["passed"] == ref["passed"])
    check(f"mock stream {sysname}: labelled simulated (backend=mock, latency not measured)",
          t[0]["backend"] == "mock" and t[0]["latency_measured"] is False and t[0]["config"]["budget"] == 8)

# --- error handling: no silent fallback
code, _ = stream("Q040", {"backend": "gpt9"}, "bad")
check("unknown backend -> 422", code == 422)
code, body = stream("Q040", {"backend": "ollama", "model": "does-not-exist:0b"}, "bad2")
check("missing Ollama model -> 503 with explanation, no fallback", code == 503 and "not installed" in body[0]["detail"], str(body))
check("sweep refuses real backends -> 422", c.post("/api/sweep", json={"backend": "ollama", "seeds": 1}).status_code == 422)
check("cancel of unknown run is a no-op", c.post("/api/cancel?run_id=nope").json()["cancelled"] is False)

# --- cancellation on a slow pipeline (mock made slow by delaying events)
orig = api.LLMClient.emit


def slow_emit(self, kind, **data):
    time.sleep(0.05)
    return orig(self, kind, **data)


api.LLMClient.emit = slow_emit
got = []
th = threading.Thread(target=lambda: got.extend(stream("Q040", {"system": "agentic"}, "cx")[1]))
th.start(); time.sleep(0.4)
r = c.post("/api/cancel?run_id=cx").json()
th.join(timeout=30)
api.LLMClient.emit = orig
t = terminal(got)
check("cancel stops a running pipeline at the next step and ends the stream with 'cancelled'",
      r["cancelled"] and len(t) == 1 and t[0]["type"] == "cancelled" and not th.is_alive(), f"{r} {[x['type'] for x in t]}")

# --- real model
if "--ollama" in sys.argv:
    st_ = c.get("/api/backends").json()["ollama"]
    check("API process reaches Ollama and finds qwen3:1.7b", st_["reachable"] and st_["model_present"], json.dumps(st_))
    before = len(c.get("/api/real-runs").json()["runs"])
    for sysname in ("chaining", "agentic"):
        t0 = time.time()
        code, m = stream("Q001", {"system": sysname, "backend": "ollama"}, f"ol-{sysname}")
        t = terminal(m)
        llm = [x["event"] for x in m if x["type"] == "event" and x["event"]["kind"] == "llm"]
        res = t[0] if t else {}
        print(f"     ollama {sysname}: {time.time() - t0:.1f}s {res.get('type')} passed={res.get('passed')} "
              f"report={res.get('report', {}).get('root_cause')}->{res.get('report', {}).get('remediation')} usage={res.get('usage')} "
              f"{res.get('message', '')}", flush=True)
        check(f"ollama {sysname}: run completes with a terminal result", len(t) == 1 and t[0]["type"] == "result")
        check(f"ollama {sysname}: every LLM call measured by Ollama (real tokens + latency)",
              llm and all(e.get("measured") and e["latency"] > 0 for e in llm) and res.get("latency_measured") is True)
        check(f"ollama {sysname}: result tagged backend=ollama model=qwen3:1.7b", res.get("backend") == "ollama" and res.get("model") == "qwen3:1.7b")
    got = []
    th = threading.Thread(target=lambda: got.extend(stream("Q040", {"system": "agentic", "backend": "ollama"}, "olcx")[1]))
    th.start(); time.sleep(2)
    c.post("/api/cancel?run_id=olcx"); th.join(timeout=300)
    check("ollama run can be cancelled (stops after the in-flight call)", [x["type"] for x in terminal(got)] == ["cancelled"])
    for _ in range(50):   # the cancelled run is recorded just after its stream closes
        runs = c.get("/api/real-runs").json()["runs"]
        if len(runs) >= before + 3:
            break
        time.sleep(0.2)
    check("real-model runs recorded separately in results/real_model_runs.jsonl", len(runs) == before + 3,
          f"before={before} after={len(runs)} last={[(r['system'], r['status']) for r in runs[-4:]]}")

print(f"\n{len(fails)} failure(s)")
sys.exit(1 if fails else 0)
