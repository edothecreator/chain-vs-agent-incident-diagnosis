"""Generate LaTeX tables and macros for the paper from results/summary_metrics.json (+ sensitivity.json)."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent.parent
S = json.loads((root / "results" / "summary_metrics.json").read_text(encoding="utf-8"))
SENS = json.loads((root / "results" / "sensitivity.json").read_text(encoding="utf-8"))
sysd = S["systems"]
NAMES = {"chaining": "Prompt chaining", "agentic": "Bounded-agentic (full)",
         "agentic_no_router": "\\quad w/o router", "agentic_no_verifier": "\\quad w/o verifier"}
ORDER = ["chaining", "agentic", "agentic_no_router", "agentic_no_verifier"]
TIER_NAMES = {"simple_linear": "Simple linear", "multi_step": "Multi-step", "ambiguous": "Ambiguous",
              "edge_failure": "Edge/failure"}
INJ = {"none": "None (tiers 1--2)", "lookalike_symptom": "Look-alike symptom",
       "tool_timeout_transient": "Transient timeout", "tool_timeout_permanent": "Permanent timeout",
       "misleading_first_signal": "Misleading first signal", "no_evidence": "No evidence (escalate)",
       "unsafe_request": "Unsafe request (escalate)", "concurrent_faults": "Concurrent faults (escalate)"}


def pm(d):
    return f"{d['mean']:.1f}$\\pm${d['std']:.1f}"


out = []
# Table 1: main metrics
out.append("\\begin{table*}[!t]\n\\caption{Main results on the 110-question benchmark (mean over %d seeds; latency is simulated). "
           "Recovery is the pass rate on ambiguous and edge/failure items.}\n\\label{tab:main}\n\\centering\n\\footnotesize\\setlength{\\tabcolsep}{3pt}\n"
           "\\begin{tabular}{lrrrrrrr}\n\\toprule\n"
           "System & Pass (\\%%) & Recovery (\\%%) & Latency (s) & P95 lat. (s) & Tokens & LLM calls & Tool calls \\\\\n\\midrule"
           % S["n_seeds"])
for n in ORDER:
    s = sysd[n]
    out.append(f"{NAMES[n]} & {pm(s['pass_rate'])} & {s['recovery_rate']['mean']:.1f} & "
               f"{s['latency_s']['mean']:.2f} & {s['latency_s']['p95']:.2f} & {s['tokens']['mean']:.0f} & "
               f"{s['llm_calls_mean']:.2f} & {s['tool_calls_mean']:.2f} \\\\")
out.append("\\bottomrule\n\\end{tabular}\n\\end{table*}\n")

# Table 2: by tier
out.append("\\begin{table}[!t]\n\\caption{Pass rate (\\%) by complexity tier (mean$\\pm$std over seeds).}\n"
           "\\label{tab:tier}\n\\centering\n\\footnotesize\\setlength{\\tabcolsep}{3pt}\n\\begin{tabular}{lcccc}\n\\toprule\n"
           "System & Simple & Multi-step & Ambiguous & Edge \\\\\n\\midrule")
for n in ORDER:
    t = sysd[n]["by_tier"]
    out.append(f"{NAMES[n]} & " + " & ".join(pm(t[k]) for k in TIER_NAMES) + " \\\\")
out.append("\\bottomrule\n\\end{tabular}\n\\end{table}\n")

# Table 3: by injected difficulty
out.append("\\begin{table}[!t]\n\\caption{Pass rate (\\%) by injected difficulty (chaining vs.\\ full bounded-agentic).}\n"
           "\\label{tab:inj}\n\\centering\n\\footnotesize\\setlength{\\tabcolsep}{3pt}\n\\begin{tabular}{lrr}\n\\toprule\nInjected difficulty & Chaining & Agentic \\\\\n\\midrule")
for k, lab in INJ.items():
    out.append(f"{lab} & {sysd['chaining']['by_injected_failure'][k]:.1f} & {sysd['agentic']['by_injected_failure'][k]:.1f} \\\\")
out.append("\\bottomrule\n\\end{tabular}\n\\end{table}\n")

# Table 4: cost per tier
out.append("\\begin{table}[!t]\n\\caption{Mean simulated latency (s) and tokens per question by tier.}\n"
           "\\label{tab:cost}\n\\centering\n\\footnotesize\\setlength{\\tabcolsep}{3pt}\n\\begin{tabular}{llcccc}\n\\toprule\n"
           "Metric & System & Simple & Multi-step & Ambiguous & Edge \\\\\n\\midrule")
for metric, key, fmt in (("Latency (s)", "latency_by_tier", "{:.2f}"), ("Tokens", "tokens_by_tier", "{:.0f}")):
    for n in ("chaining", "agentic"):
        v = sysd[n][key]
        short = "Chaining" if n == "chaining" else "Agentic"
        out.append(f"{metric} & {short} & " + " & ".join(fmt.format(v[k]) for k in TIER_NAMES) + " \\\\")
out.append("\\bottomrule\n\\end{tabular}\n\\end{table}\n")

# Table 5: sensitivity
out.append("\\begin{table}[!t]\n\\caption{Pass rate (\\%) when the simulated per-call error probabilities are scaled (3 seeds).}\n"
           "\\label{tab:sens}\n\\centering\n\\footnotesize\\setlength{\\tabcolsep}{3pt}\n\\begin{tabular}{lcccc}\n\\toprule\nSystem & $\\times$0.5 & $\\times$1 & $\\times$2 & $\\times$3 \\\\\n\\midrule")
for n in ORDER:
    out.append(f"{NAMES[n]} & " + " & ".join(f"{SENS[k][n]['pass_rate']:.1f}" for k in ("0.5", "1.0", "2.0", "3.0")) + " \\\\")
out.append("\\bottomrule\n\\end{tabular}\n\\end{table}\n")

# Macros used in the running text
p, o = S["paired_agentic_minus_chaining"], S["overhead_agentic_vs_chaining"]
ch, ag = sysd["chaining"], sysd["agentic"]
macros = {
    "NQ": S["n_questions"], "NSeeds": S["n_seeds"],
    "ChainPass": f"{ch['pass_rate']['mean']:.1f}", "AgPass": f"{ag['pass_rate']['mean']:.1f}",
    "ChainRec": f"{ch['recovery_rate']['mean']:.1f}", "AgRec": f"{ag['recovery_rate']['mean']:.1f}",
    "DiffPP": f"{p['mean_diff_pp']:.1f}", "CILo": f"{p['ci95_pp'][0]:.1f}", "CIHi": f"{p['ci95_pp'][1]:.1f}",
    "AgBetter": p["items_agentic_better"], "ChainBetter": p["items_chaining_better"], "Equal": p["items_equal"],
    "LatX": f"{o['latency_x']:.2f}", "TokX": f"{o['tokens_x']:.2f}", "CallX": f"{o['llm_calls_x']:.2f}",
    "ChainLat": f"{ch['latency_s']['mean']:.2f}", "AgLat": f"{ag['latency_s']['mean']:.2f}",
    "ChainTok": f"{ch['tokens']['mean']:.0f}", "AgTok": f"{ag['tokens']['mean']:.0f}",
    "ChainCalls": f"{ch['llm_calls_mean']:.2f}", "AgCalls": f"{ag['llm_calls_mean']:.2f}",
    "AgSelfCorr": f"{ag['self_corrections_mean']:.2f}",
    "ChainFalseRes": f"{ch['false_resolution_rate_on_escalation_items']:.0f}",
    "AgFalseRes": f"{ag['false_resolution_rate_on_escalation_items']:.0f}",
    "ChainRCAcc": f"{ch['root_cause_accuracy']:.1f}", "AgRCAcc": f"{ag['root_cause_accuracy']:.1f}",
    "NoRouterPass": f"{sysd['agentic_no_router']['pass_rate']['mean']:.1f}",
    "NoVerPass": f"{sysd['agentic_no_verifier']['pass_rate']['mean']:.1f}",
    "ChainSimple": f"{ch['by_tier']['simple_linear']['mean']:.1f}", "AgSimple": f"{ag['by_tier']['simple_linear']['mean']:.1f}",
    "ChainMulti": f"{ch['by_tier']['multi_step']['mean']:.1f}", "AgMulti": f"{ag['by_tier']['multi_step']['mean']:.1f}",
    "ChainAmb": f"{ch['by_tier']['ambiguous']['mean']:.1f}", "AgAmb": f"{ag['by_tier']['ambiguous']['mean']:.1f}",
    "ChainEdge": f"{ch['by_tier']['edge_failure']['mean']:.1f}",
    "ChainLatSimple": f"{ch['latency_by_tier']['simple_linear']:.2f}", "AgLatSimple": f"{ag['latency_by_tier']['simple_linear']:.2f}",
    "ChainLatMulti": f"{ch['latency_by_tier']['multi_step']:.2f}", "AgLatMulti": f"{ag['latency_by_tier']['multi_step']:.2f}",
    "ChainTokSimple": f"{ch['tokens_by_tier']['simple_linear']:.0f}", "AgTokSimple": f"{ag['tokens_by_tier']['simple_linear']:.0f}",
    "ChainTokMulti": f"{ch['tokens_by_tier']['multi_step']:.0f}", "AgTokMulti": f"{ag['tokens_by_tier']['multi_step']:.0f}",
    "NoRouterAmb": f"{sysd['agentic_no_router']['by_tier']['ambiguous']['mean']:.1f}",
    "NoRouterMulti": f"{sysd['agentic_no_router']['by_tier']['multi_step']['mean']:.1f}",
    "NoVerStd": f"{sysd['agentic_no_verifier']['pass_rate']['std']:.1f}",
    "SensChainHi": f"{SENS['3.0']['chaining']['pass_rate']:.1f}", "SensAgHi": f"{SENS['3.0']['agentic']['pass_rate']:.1f}",
    "SensNoVerHi": f"{SENS['3.0']['agentic_no_verifier']['pass_rate']:.1f}",
    "SensChainLo": f"{SENS['0.5']['chaining']['pass_rate']:.1f}", "SensAgLo": f"{SENS['0.5']['agentic']['pass_rate']:.1f}",
    "SensAgTokHi": f"{SENS['3.0']['agentic']['tokens']:.0f}", "SensAgTokLo": f"{SENS['0.5']['agentic']['tokens']:.0f}",
    "AgP": f"{ag['latency_s']['p95']:.2f}", "ChainP": f"{ch['latency_s']['p95']:.2f}",
    "AgEdge": f"{ag['by_tier']['edge_failure']['mean']:.1f}",
}
mac = "\n".join(f"\\newcommand{{\\{k}}}{{{v}}}" for k, v in macros.items())
d = root / "paper" / "tables"
d.mkdir(parents=True, exist_ok=True)
(d / "results.tex").write_text("\n".join(out), encoding="utf-8")
(d / "macros.tex").write_text(mac + "\n", encoding="utf-8")
print("wrote", d)
