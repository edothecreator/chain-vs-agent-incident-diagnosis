"""Build real_llm_evaluation_20.txt from the saved batch records and validate every aggregate.

python scripts/real_eval_report.py            # writes real_llm_evaluation_20.txt (project root) and a copy in results/real_llm_eval_20/
All numbers come from results/batches/real_llm_eval_20/runs.jsonl. The script aborts if any check fails.
"""
from __future__ import annotations

import json
import statistics as st
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "site" / "api"))
import batch as B  # noqa: E402
from evaluate import score  # noqa: E402

BID = "real_llm_eval_20"
BDIR = ROOT / "results" / "batches" / BID
OUT_DIR = ROOT / "results" / "real_llm_eval_20"
CHAIN, AGENT = "Prompt chaining", "Bounded-agentic"
TIERS = B.TIER_ORDER
TIER_NAME = {"simple_linear": "Simple linear", "multi_step": "Multi-step dependent", "ambiguous": "Ambiguous/branching", "edge_failure": "Edge/failure"}
VERDICTS = ["correct_resolution", "correct_escalation", "incorrect_resolution", "incorrect_escalation"]
VNAME = {"correct_resolution": "Correct resolution", "correct_escalation": "Correct escalation",
         "incorrect_resolution": "Incorrect resolution", "incorrect_escalation": "Incorrect escalation"}

manifest = json.loads((BDIR / "manifest.json").read_text(encoding="utf-8"))
state = json.loads((BDIR / "state.json").read_text(encoding="utf-8"))
selection = json.loads((OUT_DIR / "selection.json").read_text(encoding="utf-8"))
attempts = [json.loads(l) for l in (BDIR / "runs.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
items = {json.loads(l)["id"]: json.loads(l) for l in (ROOT / "data" / "benchmark_100.jsonl").read_text(encoding="utf-8").splitlines()}

problems: list[str] = []


def req(cond: bool, msg: str) -> None:
    if not cond:
        problems.append(msg)


# ------------------------------------------------------------------ integrity checks
ids = manifest["incident_ids"]
req(ids == selection["incident_ids"], "manifest IDs differ from the selection saved before the run")
req(B.select(list(items.values()), manifest["selection"]) == ids, "selection is not reproducible from the sampling seed")
req(all(sum(items[i]["tier"] == t for i in ids) == 5 for t in TIERS) and len(set(ids)) == 20, "not exactly 5 distinct incidents per tier")
req(manifest["seeds"] == [0] and [c["label"] for c in manifest["configs"]] == [CHAIN, AGENT], "unexpected seeds/configurations")
req(selection["saved_at"] <= manifest["created_at"] <= min(a["started_at"] for a in attempts), "selection/manifest not written before the first run")
req(len({a["model"] for a in attempts}) == 1 and attempts[0]["model"] == "qwen3:1.7b" and all(a["backend"] == "ollama" for a in attempts), "backend/model not constant")
req(B.fingerprint()["combined"] == manifest["code_fingerprint"]["combined"], "code/benchmark changed after the evaluation was planned")
final = B.final_attempts(attempts)
req(len(final) == 40 and all(k in final for k in (f"0|{i}|{c}" for i in ids for c in (CHAIN, AGENT))), "not all 40 planned executions have a final attempt")
for a in attempts:
    if a["status"] == "completed":
        it = items[a["id"]]
        ok, _ = score(it, a["report"])
        req(ok == a["passed"], f"{a['key']}: recorded pass {a['passed']} != re-scored {ok}")
        req(a["verdict"] == B.verdict(it["expected"], a["report"], ok), f"{a['key']}: verdict mismatch")
        req(bool(a.get("trace")) and a["trace"][-1]["kind"] == "final", f"{a['key']}: trace missing or incomplete")
        req(a["trace"][-1]["report"] == a["report"], f"{a['key']}: trace report differs from recorded report")
        llm = [e for e in a["trace"] if e["kind"] == "llm"]
        req(len(llm) == a["usage"]["calls"] and all(e.get("measured") for e in llm), f"{a['key']}: LLM events do not match usage or were not measured")
        req(sum(e["prompt_tokens"] + e["completion_tokens"] for e in llm) == a["usage"]["tokens"], f"{a['key']}: token sum mismatch")
        req(abs(sum(e["latency"] for e in llm) - a["usage"]["llm_latency"]) < 0.01 * len(llm) + 0.01, f"{a['key']}: LLM latency sum mismatch")

# ------------------------------------------------------------------ information parity from the traces
appx: dict[str, set] = {CHAIN: set(), AGENT: set()}
other_roles_with_appendix = set()
for a in attempts:
    for e in a.get("trace", []):
        if e["kind"] != "llm":
            continue
        if e["role"] in ("diagnose", "remediate"):
            appx[a["config"]["label"]].add((e["role"], e.get("appendix"), e.get("appendix_sha")))
        elif e.get("appendix"):
            other_roles_with_appendix.add(e["role"])
req(appx[CHAIN] == appx[AGENT] and len(appx[CHAIN]) == 2, f"catalogue information differs between workflows: {appx}")
req(not other_roles_with_appendix, f"unexpected appendix on roles {other_roles_with_appendix}")
req({x[2] for x in appx[CHAIN]} == set(manifest["appendix_sha"].values()), "appendix hashes differ from the manifest")

# ------------------------------------------------------------------ aggregates (computed here, then compared with the API's)
def stats(label: str) -> dict:
    rs = [r for r in final.values() if r["config"]["label"] == label]
    done = [r for r in rs if r["status"] == "completed"]
    m = lambda f: st.mean(f(r) for r in done) if done else None  # noqa: E731
    return {
        "planned": 20, "attempted": len(rs), "attempts_total": sum(1 for a in attempts if a["config"]["label"] == label),
        "completed": len(done), "infra_final": sum(r["status"] == "infra_error" for r in rs), "cancelled": sum(r["status"] == "cancelled" for r in rs),
        "passed": sum(r["passed"] for r in done),
        "tier": {t: (sum(r["passed"] for r in done if r["tier"] == t), sum(r["tier"] == t for r in done)) for t in TIERS},
        "verdicts": Counter(r["verdict"] for r in done),
        "tokens": m(lambda r: r["usage"]["tokens"]), "ptok": m(lambda r: r["usage"]["prompt_tokens"]), "ctok": m(lambda r: r["usage"]["completion_tokens"]),
        "calls": m(lambda r: r["usage"]["calls"]), "tools": m(lambda r: r["usage"]["tool_calls"]),
        "llm_s": m(lambda r: r["usage"]["llm_latency"]), "tool_s": m(lambda r: r["usage"]["tool_latency"]), "wall_s": m(lambda r: r["wall_s"]),
        "llm_s_med": st.median(r["usage"]["llm_latency"] for r in done) if done else None,
        "wall_max": max((r["wall_s"] for r in done), default=None), "calls_max": max((r["usage"]["calls"] for r in done), default=None),
        "sum_llm_s": sum(r["usage"]["llm_latency"] for r in done), "sum_wall_s": sum(r["wall_s"] for r in done),
        "tok_measured": all(e.get("prompt_tokens_measured") and e.get("completion_tokens_measured") for r in done for e in r["trace"] if e["kind"] == "llm"),
        "unparsed": sum(1 for r in done for e in r["trace"] if e["kind"] == "llm" and not e.get("parsed")),
        "llm_events": sum(1 for r in done for e in r["trace"] if e["kind"] == "llm"),
        "done": {r["id"]: r for r in done},
    }


S = {CHAIN: stats(CHAIN), AGENT: stats(AGENT)}
api_agg = {a["config"]: a for a in B.aggregate(manifest, attempts)}
for lab, s in S.items():
    a = api_agg[lab]
    req(a["completed"] == s["completed"] and a["passed"] == s["passed"] and a["infra_errors"] == s["infra_final"], f"{lab}: count mismatch with batch.aggregate")
    req(all(a["by_tier"][t]["passed"] == s["tier"][t][0] and a["by_tier"][t]["n"] == s["tier"][t][1] for t in TIERS), f"{lab}: tier mismatch")
    req(all(a["verdicts"][v] == s["verdicts"][v] for v in VERDICTS), f"{lab}: verdict mismatch")
    for k_api, k in (("mean_tokens", "tokens"), ("mean_llm_calls", "calls"), ("mean_tool_calls", "tools"), ("mean_llm_s", "llm_s"), ("mean_wall_s", "wall_s")):
        req(s[k] is None or abs(a[k_api] - s[k]) < 0.002, f"{lab}: {k} mismatch ({a[k_api]} vs {s[k]})")
    req(sum(s["verdicts"].values()) == s["completed"], f"{lab}: verdicts do not sum to completed")
    req(sum(n for _, n in s["tier"].values()) == s["completed"], f"{lab}: tiers do not sum to completed")

if problems:
    print("VALIDATION FAILED:\n  " + "\n  ".join(problems))
    sys.exit(1)

# ------------------------------------------------------------------ matched outcomes
both_done = [i for i in ids if i in S[CHAIN]["done"] and i in S[AGENT]["done"]]
cat = {"both pass": [], "only the chain passes": [], "only the agent passes": [], "both fail": []}
for i in both_done:
    c, g = S[CHAIN]["done"][i]["passed"], S[AGENT]["done"][i]["passed"]
    cat["both pass" if c and g else "only the chain passes" if c else "only the agent passes" if g else "both fail"].append(i)
infra = [a for a in attempts if a["status"] == "infra_error"]
cancelled = [a for a in attempts if a["status"] == "cancelled"]
retried = sorted({a["key"] for a in attempts if a["attempt"] > 1})


def pct(k: int, n: int) -> str:
    return f"{k}/{n} ({100 * k / n:.1f}%)" if n else f"{k}/0 (n/a)"


def f(x, nd=1):
    return "n/a" if x is None else f"{x:.{nd}f}"


C, G = S[CHAIN], S[AGENT]
pr = lambda s: s["passed"] / s["completed"] if s["completed"] else None  # noqa: E731
d_pp = None if pr(C) is None or pr(G) is None else 100 * (pr(G) - pr(C))
ratio = lambda k: None if not C[k] else G[k] / C[k]  # noqa: E731

L: list[str] = []
w = L.append
hr = "=" * 92
w(hr); w("PRELIMINARY REAL-MODEL EVALUATION · 20 INCIDENTS · qwen3:1.7b via local Ollama"); w(hr)
w("Generated from results/batches/real_llm_eval_20/runs.jsonl by scripts/real_eval_report.py. All aggregates below were")
w("recomputed from the saved records and cross-checked against the batch runner's own aggregation (all checks passed).")
w("")
w("1. WHAT THIS IS")
w("-" * 92)
w("* Real LLM calls: every LLM call went to qwen3:1.7b served by local Ollama; tokens and LLM latency are as reported/measured.")
w("* Synthetic incidents: the 20 incidents come from the project's synthetic benchmark (data/benchmark_100.jsonl).")
w("* Simulated tools: tool outputs (logs, metrics, events, deploys) come from the benchmark's simulated environment;")
w("  tool latency is simulated (0.25 s per call, 3 s per timeout) and is reported separately from measured LLM time.")
w("* This is a 20-incident sample, one model, one evaluation seed. It is NOT the 110-question benchmark result, and the")
w("  paper's published results (simulated LLM, 110 questions x 5 seeds) are unchanged and reported separately.")
w("")
w("2. SETUP AND PROVENANCE")
w("-" * 92)
det = manifest.get("model_details") or {}
w(f"Model ............... {manifest['model']}  (Ollama digest {manifest['model_digest']})")
w(f"                      {det.get('family', '?')} family, {det.get('parameter_size', '?')} parameters as reported by Ollama, {det.get('quantization_level', '?')} quantization, {det.get('format', '?')}")
w(f"Ollama .............. version {manifest['ollama_version']} at {manifest['backend_status']['host']}")
w(f"Request settings .... {json.dumps(manifest['ollama_settings'])}")
w("                      (temperature 0; think=false disables qwen3's hidden reasoning; format=json constrains output;")
w("                      num_predict caps each completion at 256 tokens)")
w(f"Prompt version ...... {manifest['prompt_version']} (shared prompt templates + catalogue appendices; appendix SHA-256 prefixes")
w(f"                      signatures={manifest['appendix_sha']['signatures']}, runbook={manifest['appendix_sha']['runbook']})")
w(f"Code revision ....... not a git repository; content fingerprint {manifest['code_fingerprint']['combined']} (SHA-256 over src/*.py,")
w("                      site/api/*.py and data/benchmark_100.jsonl; per-file hashes in the manifest). Verified unchanged")
w("                      after the run.")
w(f"Scoring ............. {manifest['scoring']}")
w(f"Planned ............. {manifest['total_executions']} pipeline executions = 20 incidents x 1 seed x 2 workflows, run sequentially")
w(f"Started / finished .. {min(a['started_at'] for a in attempts)} / {max(a['finished_at'] for a in attempts)} (UTC)")
w(f"Infra-error retries . up to {manifest['max_infra_retries']} retry per execution for infrastructure errors only; task failures never retried")
w("")
w("3. INCIDENT SAMPLE")
w("-" * 92)
w(f"Sampling ............ {selection['sampling']['method']}")
w(f"Sampling seed ....... {selection['sampling']['sampling_seed']}  (the Ablation lab's default, fixed before any real-model run of this sample;")
w("                      selection is independent of outcomes; no incident was replaced)")
w(f"Evaluation seed ..... {selection['evaluation_seed']}  (drives only simulator-side randomness; Ollama runs at temperature 0)")
w(f"Selection saved ..... {selection['saved_at']} in results/real_llm_eval_20/selection.json, before the first run")
for t in TIERS:
    w(f"  {TIER_NAME[t]:22s} {' '.join(manifest['incidents_by_tier'][t])}")
w("  Injected difficulty of the edge/failure cases: " + ", ".join(f"{i} {items[i]['injected_failure']}" for i in manifest["incidents_by_tier"]["edge_failure"]))
w("")
w("4. COMPLETION")
w("-" * 92)
w(f"{'':28s}{'Prompt chaining':>20s}{'Bounded-agentic':>20s}")
for k, lab in (("planned", "Planned executions"), ("attempts_total", "Attempts (incl. retries)"), ("completed", "Completed = evaluable"),
               ("infra_final", "Infra errors (final)"), ("cancelled", "Cancelled")):
    w(f"{lab:28s}{C[k]:>20d}{G[k]:>20d}")
w(f"{'Unparsable model outputs':28s}{C['unparsed']:>14d} of {C['llm_events']:<3d}{G['unparsed']:>14d} of {G['llm_events']:<3d}")
w("  (an unparsable output is a model answer with no JSON object; the pipeline continues with empty values. It is a task")
w("  behaviour, not an infrastructure error, and the run is scored normally.)")
w(f"Infrastructure errors: {len(infra)} attempt(s). Cancelled attempts: {len(cancelled)}. Retried executions: {len(retried)}."
  + ("" if not infra else " Details: " + "; ".join(f"{a['key']} attempt {a['attempt']}: {a['error']}" for a in infra)))
w("")
w("5. TASK RESULTS (denominator = completed runs; 20-incident sample)")
w("-" * 92)
w(f"{'':28s}{'Prompt chaining':>20s}{'Bounded-agentic':>20s}{'Difference':>22s}")
w(f"{'Overall pass':28s}{pct(C['passed'], C['completed']):>20s}{pct(G['passed'], G['completed']):>20s}{(f'{d_pp:+.1f} pp' if d_pp is not None else 'n/a'):>22s}")
for t in TIERS:
    (cp, cn), (gp, gn) = C["tier"][t], G["tier"][t]
    dd = f"{100 * (gp / gn - cp / cn):+.1f} pp" if cn and gn else "n/a"
    w(f"  {TIER_NAME[t]:26s}{pct(cp, cn):>20s}{pct(gp, gn):>20s}{dd:>22s}")
w("Outcome categories")
for v in VERDICTS:
    w(f"  {VNAME[v]:26s}{C['verdicts'][v]:>20d}{G['verdicts'][v]:>20d}")
w(f"  Expected outcomes in the sample: {sum(items[i]['expected']['outcome'] == 'resolve' for i in ids)} resolve, "
  f"{sum(items[i]['expected']['outcome'] == 'escalate' for i in ids)} escalate. The static chain cannot escalate by design.")
w("")
w("6. COST AND TIME (means per execution over completed runs)")
w("-" * 92)
w(f"{'':28s}{'Prompt chaining':>20s}{'Bounded-agentic':>20s}{'Agent - chain':>14s}{'Agent/chain':>12s}")
for k, lab, nd in (("tokens", "Tokens (prompt+completion)", 0), ("ptok", "  prompt tokens", 0), ("ctok", "  completion tokens", 0),
                   ("calls", "LLM calls", 2), ("tools", "Tool calls", 2), ("llm_s", "LLM time, measured (s)", 2),
                   ("tool_s", "Tool time, simulated (s)", 2), ("wall_s", "End-to-end wall time (s)", 2)):
    dv = None if C[k] is None or G[k] is None else G[k] - C[k]
    r = ratio(k)
    w(f"{lab:28s}{f(C[k], nd):>20s}{f(G[k], nd):>20s}{(f'{dv:+.{nd}f}' if dv is not None else 'n/a'):>14s}{(f'{r:.2f}x' if r else 'n/a'):>12s}")
w(f"{'Median LLM time (s)':28s}{f(C['llm_s_med'], 2):>20s}{f(G['llm_s_med'], 2):>20s}")
w(f"{'Max LLM calls in one run':28s}{C['calls_max']:>20d}{G['calls_max']:>20d}")
w(f"{'Total wall time (s)':28s}{f(C['sum_wall_s'], 0):>20s}{f(G['sum_wall_s'], 0):>20s}")
w("Measurement notes")
w(f"* Token counts are Ollama's prompt_eval_count/eval_count for every call: "
  f"{'available for all calls' if C['tok_measured'] and G['tok_measured'] else 'MISSING for some calls (estimated there)'}.")
w("* LLM time is measured per call around the HTTP request to Ollama (includes local queuing and model load).")
w("* End-to-end wall time is measured by the batch runner per execution; it excludes simulated tool latency, which is")
w("  added to the reported latency only, never slept.")
w("* Unavailable: monetary cost (local model, nothing billed); GPU/CPU energy; variance across seeds or models (one seed, one model);")
w("  confidence intervals (n = 20 per workflow is too small for meaningful ones and none are reported).")
w("")
w("7. MATCHED OUTCOMES (same 20 incidents)")
w("-" * 92)
for k, v in cat.items():
    w(f"  {k:24s}{len(v):>3d}  {' '.join(v)}")
w("")
w("  Per incident (chain | agent): outcome, root cause -> action, LLM calls")
for i in ids:
    row = []
    for lab in (CHAIN, AGENT):
        r = S[lab]["done"].get(i)
        row.append("not completed" if r is None else
                   f"{'PASS' if r['passed'] else 'fail'} {r['report'].get('outcome')}:{r['report'].get('root_cause')}->{r['report'].get('remediation')} ({r['usage']['calls']})")
    exp = items[i]["expected"]
    w(f"  {i} {items[i]['tier'][:9]:9s} exp {exp['outcome']}:{exp['root_cause'] or '-'}")
    w(f"       chain  {row[0]}")
    w(f"       agent  {row[1]}")
w("")
w("8. INFORMATION GIVEN TO EACH WORKFLOW (verified from the saved traces)")
w("-" * 92)
w("* Same model, same request settings, same shared prompt templates (src/common.py) for the diagnosis and remediation stages.")
w(f"* Same catalogue information: every diagnosis prompt in both workflows carried the fault-signature appendix "
  f"({manifest['appendix_sha']['signatures']}) and every remediation prompt the runbook appendix ({manifest['appendix_sha']['runbook']}); no other role")
w("  received an appendix. Checked on every LLM call in all 40 traces.")
w("* Differences required by the architectures (not by this evaluation):")
w("  - The chain calls decompose and one summarize per named service; its diagnosis sees the signals as summarized by the")
w("    model. The agent has no summary step; its diagnosis sees the raw tool signals.")
w("  - Only the agent calls triage (guard) and route (router), and only the agent's prompts can carry validator feedback")
w("    on retries (re-diagnosis, runbook or schema failure).")
w("  - Only the agent's deterministic controller uses the signature catalogue to verify a diagnosis (coverage >= 0.6) and")
w("    the runbook to check the action. The chain has no verification stage.")
w("")

interp_path = OUT_DIR / "interpretation.txt"
if interp_path.exists():
    w("9. INTERPRETATION")
    w("-" * 92)
    L.extend(interp_path.read_text(encoding="utf-8").rstrip().splitlines())
    w("")
text = "\n".join(L) + "\n"
(ROOT / "real_llm_evaluation_20.txt").write_text(text, encoding="utf-8")
(OUT_DIR / "real_llm_evaluation_20.txt").write_text(text, encoding="utf-8")
summary = {lab: {k: (v if not isinstance(v, (dict, Counter)) or k == "verdicts" else None) for k, v in s.items() if k != "done"} | {"verdicts": dict(s["verdicts"]), "tier": s["tier"]}
           for lab, s in S.items()}
(OUT_DIR / "summary.json").write_text(json.dumps({"matched": cat, "workflows": summary, "infra_errors": len(infra), "retried": retried}, indent=1, default=str), encoding="utf-8")
print("validation: all checks passed")
print(text)
