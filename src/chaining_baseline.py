"""Static prompt-chaining baseline.

decompose -> sequential execution (fixed tools per named service, one summary call each)
          -> diagnose -> remediate -> format.
No branching, retries, validation or escalation: each stage trusts the previous stage's output.
"""
from __future__ import annotations

import argparse
import json

from common import (p_decompose, p_diagnose, p_format, p_remediate, p_summarize)
from knowledge import DEFAULT_TOOLS
from llm import LLMClient
from tools import ToolEnv, render


def run(item: dict, client: LLMClient) -> dict:
    env = ToolEnv(item, client.usage, client.emit)
    q = item["question"]
    inventory = env.inventory()

    # Stage 1: task decomposition
    client.emit("node", node="decompose")
    plan = client.complete("decompose", p_decompose(q, inventory),
                           {"services": env.named_services(q)})
    services = [s for s in plan.get("services", []) if s in inventory] or env.named_services(q) or inventory[:1]

    # Stage 2: sequential execution with a fixed tool set per service
    signals: list[str] = []
    for svc in services:
        client.emit("node", node="exec")
        obs = [env.call(t, svc) for t in DEFAULT_TOOLS]
        sig = sorted({s for o in obs for s in o["signals"]})
        summary = client.complete("summarize", p_summarize(svc, [render(o) for o in obs]),
                                  {"service": svc, "signals": sig})
        signals += summary.get("signals", [])

    client.emit("node", node="diagnose")
    diag = client.complete("diagnose", p_diagnose(q, signals), {"signals": signals})
    root = diag.get("root_cause", "")
    client.emit("node", node="remediate")
    rem = client.complete("remediate", p_remediate(q, root),
                          {"root_cause": root, "question": q}).get("remediation", "")

    # Stage 3: output formatting
    client.emit("node", node="format")
    rep = client.complete("format", p_format(item["id"], "resolve", root, rem),
                          {"incident": item["id"], "outcome": "resolve", "root_cause": root, "remediation": rem})
    out = {"report": rep, "trace": {"services": services, "signals": sorted(set(signals))}}
    client.emit("node", node="report")
    client.emit("final", report=rep, trace=out["trace"])
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", default=None)
    ap.add_argument("--data", default="data/benchmark_100.jsonl")
    a = ap.parse_args()
    items = [json.loads(l) for l in open(a.data, encoding="utf-8")]
    it = next(i for i in items if a.id in (None, i["id"]))
    c = LLMClient(seed_key=f"demo|{it['id']}")
    print(json.dumps(run(it, c), indent=1), c.usage)
