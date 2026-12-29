"""Simulated observability environment built from a benchmark item.

item["env"] = {"services": {svc: {tool: {"signals": [...], "pointers": [...], "fail": None|"timeout_once"|"timeout"}}}}
"""
from __future__ import annotations

import json
import re

from llm import Usage

TOOL_LATENCY = 0.25
TIMEOUT_LATENCY = 3.0


class ToolEnv:
    def __init__(self, item: dict, usage: Usage, emit=None):
        self.services = item["env"]["services"]
        self.usage = usage
        self._emit = emit or (lambda *a, **k: None)
        self._seen_fail: set[tuple[str, str]] = set()

    def inventory(self) -> list[str]:
        return list(self.services)

    def named_services(self, question: str) -> list[str]:
        """Services from the inventory that are mentioned in the question (order of appearance)."""
        found = [(question.find(s), s) for s in self.services if re.search(rf"\b{re.escape(s)}\b", question)]
        return [s for _, s in sorted(found)]

    def call(self, tool: str, service: str) -> dict:
        self.usage.tool_calls += 1
        spec = self.services.get(service, {}).get(tool, {})
        fail = spec.get("fail")
        key = (tool, service)
        if fail == "timeout" or (fail == "timeout_once" and key not in self._seen_fail):
            self._seen_fail.add(key)
            self.usage.tool_latency += TIMEOUT_LATENCY
            obs = {"tool": tool, "service": service, "status": "timeout", "signals": [], "pointers": []}
        else:
            self.usage.tool_latency += TOOL_LATENCY
            obs = {"tool": tool, "service": service, "status": "ok",
                   "signals": list(spec.get("signals", [])), "pointers": list(spec.get("pointers", []))}
        self._emit("node", node="tools")
        self._emit("tool", **obs)
        return obs


def render(obs: dict) -> str:
    return json.dumps(obs, separators=(",", ":"))
