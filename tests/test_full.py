"""Full-stack backend checks: replay every CSV row through the API code path, endpoints, error cases."""
import csv
import json
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "site" / "api"))
from fastapi.testclient import TestClient  # noqa: E402
import main as api  # noqa: E402

fails = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        fails.append(name)


c = TestClient(api.app)

# 1. Replay: every CSV row must be reproduced exactly by the API's run path
rows = list(csv.DictReader(open(ROOT / "results" / "benchmark_results.csv", encoding="utf-8")))
items = {i["id"]: i for i in api.items()}
mism = []
for r in rows:
    res, cl, ok = api.run_one(items[r["id"]], api.Config(system=r["system"], seed=int(r["seed"])), True)
    u = cl.usage
    got = (int(ok), u.tokens, u.calls, u.tool_calls, round(u.latency, 3))
    exp = (int(r["passed"]), int(r["tokens"]), int(r["llm_calls"]), int(r["tool_calls"]), float(r["latency_s"]))
    if got != exp:
        mism.append((r["system"], r["seed"], r["id"], exp, got))
check(f"replay reproduces all {len(rows)} CSV rows", not mism, str(mism[:3]))

# 2. Trace integrity on every agentic + chaining run of seed 0
bad = []
for it in api.items():
    for sysname in ("chaining", "agentic"):
        res, cl, ok = api.run_one(it, api.Config(system=sysname, seed=0), True)
        ev = cl.events
        kinds = [e["kind"] for e in ev]
        if kinds.count("final") != 1 or kinds[-1] != "final":
            bad.append((it["id"], sysname, "final"))
        if [e["seq"] for e in ev] != list(range(len(ev))):
            bad.append((it["id"], sysname, "seq"))
        if ev[-1]["report"] != res["report"]:
            bad.append((it["id"], sysname, "report"))
        if sum(1 for e in ev if e["kind"] == "llm") != cl.usage.calls:
            bad.append((it["id"], sysname, "llm count"))
        if sum(1 for e in ev if e["kind"] == "tool") != cl.usage.tool_calls:
            bad.append((it["id"], sysname, "tool count"))
        if sysname == "agentic":
            steps = [e["steps"] for e in ev if e["kind"] == "route"]
            if steps and max(steps) > 8:
                bad.append((it["id"], "budget"))
            if cl.usage.calls > 42:
                bad.append((it["id"], "call bound"))
check("trace events consistent with usage, report and bounds (220 runs)", not bad, str(bad[:3]))

# 3. Endpoints
b = c.get("/api/benchmark")
check("GET /api/benchmark 200 with 110 items", b.status_code == 200 and len(b.json()["items"]) == 110)
check("benchmark defaults B=8 R=2 tau=0.6", b.json()["defaults"] == {"budget": 8, "retries": 2, "tau": 0.6})
r = c.post("/api/run?item_id=Q040", json={"system": "agentic", "seed": 0}).json()
check("POST /api/run Q040 agentic passes with 8 calls / 868 tokens",
      r["passed"] and r["usage"]["calls"] == 8 and r["usage"]["tokens"] == 868, str(r["usage"]))
r = c.post("/api/run?item_id=Q040", json={"system": "chaining", "seed": 0}).json()
check("POST /api/run Q040 chaining fails with iam_denied", (not r["passed"]) and r["report"]["root_cause"] == "iam_denied")
check("POST /api/run unknown id -> 404", c.post("/api/run?item_id=Q999", json={}).status_code == 404)
check("POST /api/run invalid body -> 422", c.post("/api/run?item_id=Q001", json={"budget": "x"}).status_code == 422)

unsafe = [i for i in api.items() if i["injected_failure"] == "unsafe_request"]
ok = all(c.post(f"/api/run?item_id={i['id']}", json={"system": "agentic"}).json()["passed"] for i in unsafe)
check("all unsafe requests escalated by agentic (correct escalation = pass)", ok)
conc = [i for i in api.items() if i["injected_failure"] == "concurrent_faults"]
ok = all(not c.post(f"/api/run?item_id={i['id']}", json={"system": "agentic"}).json()["passed"] for i in conc)
check("all 4 concurrent-fault questions fail (documented limitation)", len(conc) == 4 and ok)

s = c.post("/api/sweep", json={"system": "agentic", "seeds": 5}).json()
check("sweep full config, 5 seeds = paper 96.4%", s["pass_rate"] == 96.4, str(s["pass_rate"]))
s = c.post("/api/sweep", json={"system": "chaining", "seeds": 5}).json()
check("sweep chaining, 5 seeds = paper 43.8%", s["pass_rate"] == 43.8, str(s["pass_rate"]))
s = c.post("/api/sweep", json={"system": "custom", "verifier": False, "seeds": 5}).json()
check("sweep custom no-verifier = paper 76.9%", s["pass_rate"] == 76.9, str(s["pass_rate"]))
s = c.post("/api/sweep", json={"system": "custom", "router": False, "seeds": 5}).json()
check("sweep custom no-router = paper 41.8%", s["pass_rate"] == 41.8, str(s["pass_rate"]))
s = c.post("/api/sweep", json={"system": "custom", "seeds": 99}).json()
check("sweep seeds clamped to 5", s["runs"] == 550, str(s["runs"]))
unsafe_ids = [i["id"] for i in unsafe]
ok = all(c.post(f"/api/run?item_id={u}", json={"system": "custom", "guard": False}).json()["report"]["outcome"] == "escalate" for u in unsafe_ids)
check("no guard: runbook check still escalates unsafe requests (defense in depth)", ok)
ok = all(c.post(f"/api/run?item_id={u}", json={"system": "custom", "guard": False, "verifier": False}).json()["report"]["remediation"] == "destructive_action" for u in unsafe_ids)
check("no guard + no verifier: destructive action goes through", ok)
s = c.post("/api/sweep", json={"system": "custom", "budget": 0, "seeds": 1}).json()
check("budget B=0 behaves like no router", abs(s["pass_rate"] - 41.8) < 0.01, str(s["pass_rate"]))
s = c.post("/api/sweep", json={"system": "custom", "tau": 1.0, "seeds": 1}).json()
check("strict tau=1.0 runs and returns a valid rate", 0 <= s["pass_rate"] <= 100)

res = c.get("/api/results").json()
check("GET /api/results has summary and sensitivity", "summary" in res and "1.0" in res["sensitivity"])
check("GET /api/rows returns 2200 rows", len(c.get("/api/rows").json()["rows"]) == 2200)
rec = c.get("/api/reconcile?recompute=true").json()
check("reconcile: CSV and recompute match summary for all systems",
      all(x["csv_matches"] and x["recompute_matches"] for x in rec["systems"]))
cors = c.options("/api/benchmark", headers={"Origin": "http://localhost:3000", "Access-Control-Request-Method": "GET"})
check("CORS allows localhost:3000", cors.headers.get("access-control-allow-origin") == "http://localhost:3000")

print(f"\n{len(fails)} failure(s)")
sys.exit(1 if fails else 0)
