"""Batch evaluation checks (simulated backend; uses a temporary batch directory)."""
import csv
import json
import sys
import tempfile
import time
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "site" / "api"))
from fastapi.testclient import TestClient  # noqa: E402
import batch as B  # noqa: E402
import main as api  # noqa: E402

tmp = Path(tempfile.mkdtemp(prefix="batches-"))
B.BATCHES = tmp
c = TestClient(api.app)
fails = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""), flush=True)
    if not cond:
        fails.append(name)


def wait(bid, timeout=120):
    t = time.time()
    while time.time() - t < timeout:
        s = c.get(f"/api/batch/{bid}").json()
        if s["state"]["status"] not in ("running", "planned"):
            return s
        time.sleep(0.1)
    raise TimeoutError(bid)


items = api.items()
# ---- selection
sel = lambda spec: B.select(items, spec)  # noqa: E731
check("all = 110", len(sel({"mode": "all"})) == 110)
r1, r2 = sel({"mode": "random", "n": 12, "sampling_seed": 5}), sel({"mode": "random", "n": 12, "sampling_seed": 5})
check("random N: 12 distinct IDs, reproducible from the sampling seed", len(set(r1)) == 12 and r1 == r2 and r1 != sel({"mode": "random", "n": 12, "sampling_seed": 6}))
check("range Q010-Q015 inclusive (either order)", sel({"mode": "range", "start": "Q015", "end": "Q010"}) == [f"Q0{i}" for i in range(10, 16)])
check("explicit IDs: deduplicated, case-insensitive, benchmark order", sel({"mode": "ids", "ids": "q003, Q001 Q003"}) == ["Q001", "Q003"])
bal = sel({"mode": "balanced", "per_tier": 5, "sampling_seed": 9})
tiers = [api.item_by_id(i)["tier"] for i in bal]
check("balanced: exactly 5 distinct per tier", len(bal) == 20 and all(tiers.count(t) == 5 for t in B.TIER_ORDER))
for bad in ({"mode": "ids", "ids": "Q999"}, {"mode": "random", "n": 0, "sampling_seed": 1}, {"mode": "balanced", "per_tier": 26, "sampling_seed": 1}, {"mode": "nope"}):
    check(f"invalid selection rejected: {bad}", c.post("/api/batch/preview", json={"selection": bad}).status_code == 422)

# ---- preview
pv = c.post("/api/batch/preview", json={"selection": {"mode": "balanced", "per_tier": 5, "sampling_seed": 9}, "seed_count": 2}).json()
check("preview: totals = incidents x seeds x configs, configurations listed", pv["total_executions"] == 20 * 2 * 2 and [x["label"] for x in pv["configs"]] == ["Prompt chaining", "Bounded-agentic"])
check("preview: estimate is labelled approximate with its basis", pv["estimate"]["approximate"] and pv["estimate"]["total_s"] is not None and "basis" in pv["estimate"])

# ---- full simulated batch equals the published seed-0 rows
bid = c.post("/api/batch", json={"name": "t-all", "selection": {"mode": "all"}, "seed_count": 1}).json()["batch_id"]
s = wait(bid)
pub = {}
with open(ROOT / "results" / "benchmark_results.csv", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
        if r["seed"] == "0" and r["system"] in ("chaining", "agentic"):
            pub[(r["system"], r["id"])] = (int(r["passed"]), int(r["tokens"]))
runs = c.get(f"/api/batch/{bid}?runs=true").json()["runs"]
same = all(pub[(r["config"]["system"], r["id"])] == (int(r["passed"]), r["usage"]["tokens"]) for r in runs)
check("simulated batch (110 x 2) completes and matches every published seed-0 row", s["state"]["status"] == "completed" and len(runs) == 220 and same)
agg = {a["config"]: a for a in s["aggregates"]}
check("aggregates computed from saved records", agg["Bounded-agentic"]["completed"] == 110 and agg["Bounded-agentic"]["passed"] == sum(r["passed"] for r in runs if r["config"]["system"] == "agentic"))
check("manifest written with IDs, configs and code fingerprint", json.loads((tmp / bid / "manifest.json").read_text())["incident_ids"] == sel({"mode": "all"}))

# ---- cancel then resume (slow the pipeline down)
orig = api.LLMClient.emit
api.LLMClient.emit = lambda self, kind, **d: (time.sleep(0.05), orig(self, kind, **d))[1]   # ~1-2 s per run, so the cancel lands mid-run
bid = c.post("/api/batch", json={"name": "t-cancel", "selection": {"mode": "range", "start": "Q001", "end": "Q030"}}).json()["batch_id"]
time.sleep(2.5)
check("cancel accepted while running", c.post(f"/api/batch/{bid}/cancel").json()["cancelling"])
s = wait(bid)
before = [r for r in c.get(f"/api/batch/{bid}?runs=true").json()["runs"]]
check("cancelled batch keeps its completed runs and records the interrupted one", s["state"]["status"] == "cancelled" and any(r["status"] == "completed" for r in before) and before[-1]["status"] == "cancelled")
api.LLMClient.emit = orig
c.post(f"/api/batch/{bid}/resume")
s = wait(bid)
after = c.get(f"/api/batch/{bid}?runs=true").json()["runs"]
done_keys = [r["key"] for r in after if r["status"] == "completed"]
check("resume finishes the plan without repeating completed runs", s["state"]["status"] == "completed" and len(done_keys) == 60 and len(set(done_keys)) == 60)
check("cancelled attempt kept in the log, re-run as a later attempt", any(r["status"] == "cancelled" for r in after) and any(r["attempt"] == 2 and r["status"] == "completed" for r in after))

# ---- infrastructure errors are retried and recorded, never counted as task failures
calls = {"n": 0}
real_run = B.BatchRunner.__dict__["_attempt"]
orig_fn = api.RUNNER.run_fn


def flaky(it, cfg, seed, backend, model, hook):
    calls["n"] += 1
    if it["id"] == "Q002" and cfg["system"] == "agentic" and calls.get("q2", 0) < 1:
        calls["q2"] = 1
        raise api.BackendError("injected: connection refused")
    if it["id"] == "Q003" and cfg["system"] == "chaining":
        raise api.BackendError("injected: always down")
    return orig_fn(it, cfg, seed, backend, model, hook)


api.RUNNER.run_fn = flaky
bid = c.post("/api/batch", json={"name": "t-infra", "selection": {"mode": "ids", "ids": "Q001,Q002,Q003"}, "max_infra_retries": 1}).json()["batch_id"]
s = wait(bid)
api.RUNNER.run_fn = orig_fn
rr = c.get(f"/api/batch/{bid}?runs=true").json()["runs"]
q2 = [r for r in rr if r["id"] == "Q002" and r["config"]["system"] == "agentic"]
q3 = [r for r in rr if r["id"] == "Q003" and r["config"]["system"] == "chaining"]
check("transient infra error retried once; both attempts saved", [r["status"] for r in q2] == ["infra_error", "completed"])
check("persistent infra error: 1 + 1 retry attempts, not evaluated", [r["status"] for r in q3] == ["infra_error", "infra_error"])
a = {x["config"]: x for x in s["aggregates"]}
check("aggregates separate infra errors from task failures", a["Prompt chaining"]["completed"] == 2 and a["Prompt chaining"]["infra_errors"] == 1 and a["Bounded-agentic"]["infra_attempts"] == 1)

# ---- fingerprint guard
bid = c.post("/api/batch/preview", json={}).json()
bid = api.RUNNER.create({**api._plan(api.Plan(name="t-fp", selection={"mode": "ids", "ids": "Q001"})), "code_fingerprint": {"combined": "000", "files": {}}})
check("resume refused when code/benchmark changed since planning", c.post(f"/api/batch/{bid}/resume").status_code == 409)
check("batch list includes saved batches", len(c.get("/api/batches").json()["batches"]) >= 4)

print(f"\n{len(fails)} failure(s)")
sys.exit(1 if fails else 0)
