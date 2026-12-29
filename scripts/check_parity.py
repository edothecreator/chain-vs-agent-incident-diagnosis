"""Static check that both workflows receive the same catalogue information from the real-model client.

python scripts/check_parity.py
"""
import inspect
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
import agentic_workflow as aw  # noqa: E402
import chaining_baseline as cb  # noqa: E402
import llm  # noqa: E402

src_cb, src_aw = inspect.getsource(cb), inspect.getsource(aw)
roles = ("decompose", "summarize", "triage", "diagnose", "route", "remediate", "format")
used = {name: [r for r in roles if f'complete("{r}"' in s] for name, s in (("chain", src_cb), ("agent", src_aw))}
print("LLM roles used  chain:", used["chain"], " agent:", used["agent"])
for role, builder in (("diagnose", "p_diagnose"), ("remediate", "p_remediate")):
    print(f"{role:9s} prompt builder {builder}: chain={builder in src_cb} agent={builder in src_aw}")
cmp = inspect.getsource(llm.LLMClient.complete)
print("appendix chosen by role only (no workflow-specific branch):",
      '{"remediate": ("runbook", RUNBOOK_APPENDIX), "diagnose": ("signatures", SIGNATURE_APPENDIX)}.get(role)' in cmp and "system" not in cmp)
ok = all(r in used["chain"] and r in used["agent"] for r in ("diagnose", "remediate"))
print("PARITY", "OK" if ok else "FAILED")
sys.exit(0 if ok else 1)
