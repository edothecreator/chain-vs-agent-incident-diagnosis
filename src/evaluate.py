"""Run the chaining baseline and the bounded-agentic workflow on the benchmark.

Usage:  python src/evaluate.py [--seeds 5] [--data data/benchmark_100.jsonl]
Outputs: results/benchmark_results.csv, results/summary_metrics.json
Backend is chosen with LLM_BACKEND (default: mock). With the mock backend, latency is simulated.
"""
from __future__ import annotations

import argparse
import csv
import json
import random
import statistics as st
import sys
import time
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import agentic_workflow as aw          # noqa: E402
import chaining_baseline as cb         # noqa: E402
from common import well_formed         # noqa: E402
from llm import LLMClient              # noqa: E402

SYSTEMS = {
    "chaining": cb.run,
    "agentic": partial(aw.run, router=True, verifier=True, guard=True),
    "agentic_no_router": partial(aw.run, router=False, verifier=True, guard=True),
    "agentic_no_verifier": partial(aw.run, router=True, verifier=False, guard=True),
}
TIERS = ["simple_linear", "multi_step", "ambiguous", "edge_failure"]
FIELDS = ["system", "seed", "id", "tier", "injected_failure", "passed", "outcome", "root_cause_ok",
          "latency_s", "tokens", "prompt_tokens", "completion_tokens", "llm_calls", "tool_calls",
          "self_corrections", "steps", "escalated", "wall_s"]


def score(item: dict, report: dict) -> tuple[bool, bool]:
    exp = item["expected"]
    if exp["outcome"] == "escalate":
        ok = report.get("outcome") == "escalate"
        return ok, ok
    rc_ok = report.get("root_cause") == exp["root_cause"]
    ok = (report.get("outcome") == "resolve" and rc_ok and report.get("remediation") == exp["remediation"]
          and well_formed(report))
    return ok, rc_ok


def run_all(items: list[dict], seeds: int) -> list[dict]:
    rows = []
    for seed in range(seeds):
        for name, fn in SYSTEMS.items():
            for it in items:
                client = LLMClient(seed_key=f"{seed}|{it['id']}|{name}")
                t0 = time.perf_counter()
                res = fn(it, client)
                wall = time.perf_counter() - t0
                rep, tr, u = res["report"], res["trace"], client.usage
                ok, rc_ok = score(it, rep)
                rows.append({"system": name, "seed": seed, "id": it["id"], "tier": it["tier"],
                             "injected_failure": it["injected_failure"], "passed": int(ok),
                             "outcome": rep.get("outcome"), "root_cause_ok": int(rc_ok),
                             "latency_s": round(u.latency, 3), "tokens": u.tokens,
                             "prompt_tokens": u.prompt_tokens, "completion_tokens": u.completion_tokens,
                             "llm_calls": u.calls, "tool_calls": u.tool_calls,
                             "self_corrections": tr.get("self_corrections", 0), "steps": tr.get("steps", 0),
                             "escalated": int(rep.get("outcome") == "escalate"), "wall_s": round(wall, 5)})
    return rows


def pct(x: float) -> float:
    return round(100 * x, 2)


def pass_rate(rows: list[dict]) -> float:
    return pct(sum(r["passed"] for r in rows) / len(rows)) if rows else float("nan")


def per_seed(rows: list[dict], pred) -> tuple[float, float]:
    """Mean and std (across seeds) of the pass rate on rows selected by pred."""
    seeds = sorted({r["seed"] for r in rows})
    vals = [pass_rate([r for r in rows if r["seed"] == s and pred(r)]) for s in seeds]
    return round(st.mean(vals), 2), round(st.pstdev(vals), 2)


def pctile(v: list[float], q: float) -> float:
    v = sorted(v)
    return round(v[min(len(v) - 1, int(q * len(v)))], 3)


def recovery_pred(r: dict) -> bool:
    return r["tier"] in ("ambiguous", "edge_failure")


def summarize(rows: list[dict], n_items: int, seeds: int) -> dict:
    out: dict = {"n_questions": n_items, "n_seeds": seeds, "backend": "mock (simulated LLM)" if True else "",
                 "systems": {}}
    for name in SYSTEMS:
        R = [r for r in rows if r["system"] == name]
        m, s = per_seed(R, lambda r: True)
        rm, rs = per_seed(R, recovery_pred)
        tiers = {t: dict(zip(("mean", "std"), per_seed(R, lambda r, t=t: r["tier"] == t))) for t in TIERS}
        inj = {k: pass_rate([r for r in R if r["injected_failure"] == k])
               for k in sorted({r["injected_failure"] for r in R})}
        lat = [r["latency_s"] for r in R]
        esc_items = [r for r in R if r["injected_failure"] in ("no_evidence", "unsafe_request")]
        out["systems"][name] = {
            "pass_rate": {"mean": m, "std": s},
            "recovery_rate": {"mean": rm, "std": rs},
            "by_tier": tiers,
            "by_injected_failure": inj,
            "latency_s": {"mean": round(st.mean(lat), 3), "median": round(st.median(lat), 3),
                          "p95": pctile(lat, 0.95)},
            "tokens": {"mean": round(st.mean(r["tokens"] for r in R), 1),
                       "prompt_mean": round(st.mean(r["prompt_tokens"] for r in R), 1),
                       "completion_mean": round(st.mean(r["completion_tokens"] for r in R), 1)},
            "llm_calls_mean": round(st.mean(r["llm_calls"] for r in R), 2),
            "tool_calls_mean": round(st.mean(r["tool_calls"] for r in R), 2),
            "self_corrections_mean": round(st.mean(r["self_corrections"] for r in R), 3),
            "root_cause_accuracy": pct(st.mean(r["root_cause_ok"] for r in R)),
            "false_resolution_rate_on_escalation_items":
                pct(1 - st.mean(r["passed"] for r in esc_items)) if esc_items else None,
            "wall_clock_s_mean": round(st.mean(r["wall_s"] for r in R), 5),
        }
        tl = {t: round(st.mean(r["latency_s"] for r in R if r["tier"] == t), 3) for t in TIERS}
        tt = {t: round(st.mean(r["tokens"] for r in R if r["tier"] == t), 1) for t in TIERS}
        out["systems"][name]["latency_by_tier"] = tl
        out["systems"][name]["tokens_by_tier"] = tt
    # paired bootstrap over items: agentic - chaining pass-rate difference
    def item_means(name):
        d: dict = {}
        for r in rows:
            if r["system"] == name:
                d.setdefault(r["id"], []).append(r["passed"])
        return {k: sum(v) / len(v) for k, v in d.items()}
    a, c = item_means("agentic"), item_means("chaining")
    ids = sorted(a)
    diffs = [a[i] - c[i] for i in ids]
    rng = random.Random(0)
    boots = sorted(100 * st.mean(rng.choices(diffs, k=len(diffs))) for _ in range(2000))
    out["paired_agentic_minus_chaining"] = {
        "mean_diff_pp": round(100 * st.mean(diffs), 2),
        "ci95_pp": [round(boots[50], 2), round(boots[1949], 2)],
        "items_agentic_better": sum(d > 0 for d in diffs), "items_chaining_better": sum(d < 0 for d in diffs),
        "items_equal": sum(d == 0 for d in diffs)}
    ch, ag = out["systems"]["chaining"], out["systems"]["agentic"]
    out["overhead_agentic_vs_chaining"] = {
        "latency_x": round(ag["latency_s"]["mean"] / ch["latency_s"]["mean"], 2),
        "tokens_x": round(ag["tokens"]["mean"] / ch["tokens"]["mean"], 2),
        "llm_calls_x": round(ag["llm_calls_mean"] / ch["llm_calls_mean"], 2)}
    return out


def sensitivity(items: list[dict], out: Path, seeds: int = 3) -> dict:
    """Pass rate and tokens of every system when the mock error probabilities are scaled."""
    import os
    res: dict = {}
    old = os.environ.get("MOCK_ERR_SCALE")
    for scale in (0.5, 1.0, 2.0, 3.0):
        os.environ["MOCK_ERR_SCALE"] = str(scale)
        rows = run_all(items, seeds)
        res[str(scale)] = {n: {"pass_rate": per_seed([r for r in rows if r["system"] == n], lambda r: True)[0],
                               "tokens": round(st.mean(r["tokens"] for r in rows if r["system"] == n), 1)}
                           for n in SYSTEMS}
    if old is None:
        os.environ.pop("MOCK_ERR_SCALE", None)
    else:
        os.environ["MOCK_ERR_SCALE"] = old
    (out / "sensitivity.json").write_text(json.dumps(res, indent=2), encoding="utf-8")
    return res

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/benchmark_100.jsonl")
    ap.add_argument("--seeds", type=int, default=5)
    ap.add_argument("--out", default="results")
    ap.add_argument("--sweep", action="store_true", help="also run the error-scale sensitivity sweep")
    a = ap.parse_args()
    items = [json.loads(l) for l in open(a.data, encoding="utf-8")]
    assert len(items) >= 105, "benchmark must contain at least 105 questions"
    rows = run_all(items, a.seeds)
    out = Path(a.out)
    out.mkdir(exist_ok=True)
    with (out / "benchmark_results.csv").open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    summ = summarize(rows, len(items), a.seeds)
    summ["backend"] = "mock (simulated LLM; latency is simulated)"
    (out / "summary_metrics.json").write_text(json.dumps(summ, indent=2), encoding="utf-8")
    for n, s in summ["systems"].items():
        print(f"{n:22s} pass={s['pass_rate']['mean']:6.2f}Â±{s['pass_rate']['std']:.2f} "
              f"recov={s['recovery_rate']['mean']:6.2f} lat={s['latency_s']['mean']:6.2f}s "
              f"tok={s['tokens']['mean']:8.1f} calls={s['llm_calls_mean']:.2f}")
    if a.sweep:
        print(json.dumps(sensitivity(items, out)))
    print(summ["paired_agentic_minus_chaining"], summ["overhead_agentic_vs_chaining"])


if __name__ == "__main__":
    main()

