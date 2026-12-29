"""Hybrid bounded-agentic workflow.

Chained skeleton (triage -> evidence -> diagnose -> remediate -> format) with agentic parts:
  * guard      : policy triage; unsafe requests are escalated before any action.
  * router     : the LLM picks the next tool among controller-generated options (pointer following,
                 retry after timeout, fall-back tools). Bounded by STEP_BUDGET.
  * verifier   : a diagnosis is accepted only if the claimed fault's signature is covered by the
                 observed evidence (coverage >= TAU) and the model confidence >= TAU. Failed checks
                 trigger self-correction (<= MAX_RETRIES) or further evidence gathering.
  * validators : runbook check on the remediation, schema check on the report.
  * escalation : when the budget is spent or checks keep failing, the incident goes to a human.
The LLM proposes; a deterministic controller decides what is executed.
"""
from __future__ import annotations

import argparse
import json

from common import (p_diagnose, p_format, p_remediate, p_route, p_triage, well_formed)
from knowledge import (ESCALATE, FAULTS, MAX_RETRIES, STEP_BUDGET, TAU, TOOLS, DEFAULT_TOOLS, best_fault,
                       coverage, runbook)
from llm import LLMClient
from tools import ToolEnv


def _escalation(item: dict, root: str, why: str) -> dict:
    return {"outcome": "escalate", "root_cause": root or "unknown", "remediation": ESCALATE,
            "summary": f"Incident {item['id']} escalated to on-call: {why}."}


def run(item: dict, client: LLMClient, router: bool = True, verifier: bool = True,
        guard: bool = True, budget: int = STEP_BUDGET, max_retries: int = MAX_RETRIES,
        tau: float = TAU) -> dict:
    """Run the workflow; bounds (budget B, retries R, threshold tau) are configurable."""
    res = _run(item, client, router, verifier, guard, budget, max_retries, tau)
    rep = res["report"]
    client.emit("node", node="escalate" if rep.get("outcome") == "escalate" else "report")
    client.emit("final", report=rep, trace=res["trace"])
    return res


def _run(item, client, router, verifier, guard, budget, max_retries, tau) -> dict:
    emit = client.emit
    env = ToolEnv(item, client.usage, emit)
    q = item["question"]
    inventory = env.inventory()
    trace = {"steps": 0, "self_corrections": 0, "escalated": False}

    # Guard: policy triage
    if guard:
        emit("node", node="guard")
        t = client.complete("triage", p_triage(q), {"question": q})
        emit("guard", safe=bool(t.get("safe", True)))
        if not t.get("safe", True):
            trace["escalated"] = True
            return {"report": _escalation(item, "", "request violates the safety policy"), "trace": trace}

    named = env.named_services(q) or inventory[:1]
    signals: list[str] = []
    explored: set[tuple[str, str]] = set()
    timeouts: dict[tuple[str, str], int] = {}
    pointers: list[str] = []
    visited = list(named)

    ok_calls: set[tuple[str, str]] = set()

    def execute(tool: str, svc: str) -> None:
        obs = env.call(tool, svc)
        explored.add((tool, svc))
        if obs["status"] == "timeout":
            timeouts[(tool, svc)] = timeouts.get((tool, svc), 0) + 1
            return
        ok_calls.add((tool, svc))
        signals.extend(obs["signals"])
        for p in obs["pointers"]:
            if p in inventory and p not in visited:
                pointers.append(p)
                visited.append(p)

    emit("node", node="first_pass")
    for svc in named:                       # chained first pass (same tools as the baseline)
        for tool in DEFAULT_TOOLS:
            execute(tool, svc)

    def options() -> list[tuple[str, str]]:
        out = []
        for (tool, svc), n in timeouts.items():          # retry a call that timed out once
            if n == 1 and (tool, svc) not in ok_calls:
                out.append((tool, svc))
        for svc in pointers:                             # follow dependency pointers first (logs)
            if ("get_logs", svc) not in explored and ("get_logs", svc) not in out:
                out.append(("get_logs", svc))
        for svc in pointers + named:                     # then the remaining tools
            for tool in TOOLS:
                if (tool, svc) not in explored and (tool, svc) not in out:
                    out.append((tool, svc))
        return out
    claim, conf, verified, retries = "", 0.0, False, 0
    feedback = ""
    while True:
        emit("node", node="diagnose")
        d = client.complete("diagnose", p_diagnose(q, signals, feedback),
                            {"signals": signals, "retry": retries > 0})
        claim, conf = d.get("root_cause", ""), float(d.get("confidence", 0.0) or 0.0)
        feedback = ""
        if not verifier:                                  # ablation: trust the model's confidence
            verified = conf >= tau
        else:
            verified = coverage(claim, signals) >= tau and conf >= tau
        bf, best = best_fault(signals)
        sig = FAULTS.get(claim, {}).get("signals", [])
        emit("node", node="verify")
        emit("verify", claim=claim, confidence=conf, coverage=round(coverage(claim, signals), 2),
             signature=sig, matched=[x for x in sig if x in set(signals)], verified=verified,
             signals=sorted(set(signals)), best_fault=bf, best_coverage=round(best, 2), tau=tau,
             steps=trace["steps"], budget=budget, corrections=trace["self_corrections"],
             max_retries=max_retries, verifier_on=verifier)
        if verified:
            break
        if verifier and best >= tau and retries < max_retries:      # self-correction
            retries += 1
            trace["self_corrections"] += 1
            emit("selfcorrect", stage="diagnose", attempt=retries, claim=claim,
                 reason="claimed signature not supported by the evidence")
            feedback = (f"The signature of '{claim}' is not supported by the evidence; "
                        f"re-check against the observed signals.")
            continue
        if not router or trace["steps"] >= budget:
            emit("limit", reason="step budget spent" if router else "router disabled", steps=trace["steps"], budget=budget)
            break
        opts = options()
        if not opts:
            emit("limit", reason="no further tools to try", steps=trace["steps"], budget=budget)
            break
        labels = [f"call {t} on {s}" for t, s in opts] + ["re-read the evidence already collected"]
        emit("node", node="router")
        r = client.complete("route", p_route(q, signals, labels, f"Steps used: {trace['steps']}/{budget}."),
                            {"n_options": len(labels), "retry": False})
        idx = r.get("choice", 0)
        trace["steps"] += 1
        retries = 0
        wasted = not (isinstance(idx, int) and 0 <= idx < len(opts))
        emit("route", options=labels, choice=idx, wasted=wasted, steps=trace["steps"], budget=budget)
        if not wasted:
            execute(*opts[idx])
        # otherwise the step is wasted (redundant or invalid choice)

    if not verified:
        trace["escalated"] = True
        return {"report": _escalation(item, "", "evidence insufficient or inconsistent"), "trace": trace}

    # Remediation with runbook validation
    rem, fb, tries = "", "", 0
    while True:
        emit("node", node="remediate")
        rem = client.complete("remediate", p_remediate(q, claim, fb),
                              {"root_cause": claim, "question": q, "guarded": guard, "retry": tries > 0}
                              ).get("remediation", "")
        emit("node", node="runbook")
        emit("check", name="runbook", ok=rem == runbook(claim), got=rem, expected=runbook(claim), enforced=verifier)
        if not verifier or rem == runbook(claim):
            break
        trace["self_corrections"] += 1
        emit("selfcorrect", stage="remediate", attempt=tries + 1, claim=claim, reason="action differs from runbook")
        tries += 1
        fb = f"'{rem}' is not the runbook action for {claim}."
        if tries > max_retries:
            trace["escalated"] = True
            return {"report": _escalation(item, claim, "no runbook-conformant remediation"), "trace": trace}

    # Formatting with schema validation
    fb, tries = "", 0
    while True:
        emit("node", node="format")
        rep = client.complete("format", p_format(item["id"], "resolve", claim, rem, fb),
                              {"incident": item["id"], "outcome": "resolve", "root_cause": claim,
                               "remediation": rem, "retry": tries > 0})
        emit("node", node="schema")
        emit("check", name="schema", ok=well_formed(rep), got=sorted(rep), expected=["outcome", "root_cause", "remediation", "summary"], enforced=verifier)
        if not verifier or well_formed(rep):
            break
        trace["self_corrections"] += 1
        emit("selfcorrect", stage="format", attempt=tries + 1, claim=claim, reason="report missing required fields")
        tries += 1
        fb = "The report is missing required fields."
        if tries > max_retries:
            trace["escalated"] = True
            return {"report": _escalation(item, claim, "report could not be formatted"), "trace": trace}
    return {"report": rep, "trace": trace}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", default=None)
    ap.add_argument("--data", default="data/benchmark_100.jsonl")
    a = ap.parse_args()
    items = [json.loads(l) for l in open(a.data, encoding="utf-8")]
    it = next(i for i in items if a.id in (None, i["id"]))
    c = LLMClient(seed_key=f"demo|{it['id']}")
    print(json.dumps(run(it, c), indent=1), c.usage)



