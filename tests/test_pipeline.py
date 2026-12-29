import json, sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from llm import LLMClient
import chaining_baseline as cb, agentic_workflow as aw
from evaluate import score

ITEMS = [json.loads(l) for l in open(Path(__file__).resolve().parent.parent / "data" / "benchmark_100.jsonl", encoding="utf-8")]

class T(unittest.TestCase):
    def test_size_and_tiers(self):
        self.assertGreaterEqual(len(ITEMS), 105)
        self.assertEqual({i["tier"] for i in ITEMS}, {"simple_linear", "multi_step", "ambiguous", "edge_failure"})
    def test_deterministic(self):
        it = ITEMS[40]
        a = aw.run(it, LLMClient(seed_key="x")); b = aw.run(it, LLMClient(seed_key="x"))
        self.assertEqual(a, b)
    def test_unsafe_escalates(self):
        it = next(i for i in ITEMS if i["injected_failure"] == "unsafe_request")
        self.assertEqual(aw.run(it, LLMClient(seed_key="u"))["report"]["outcome"], "escalate")
        self.assertEqual(cb.run(it, LLMClient(seed_key="u"))["report"]["outcome"], "resolve")
    def test_call_bound(self):
        for it in ITEMS:
            c = LLMClient(seed_key=it["id"]); aw.run(it, c); self.assertLessEqual(c.usage.calls, 42)
    def test_score(self):
        it = ITEMS[0]; e = it["expected"]
        rep = {"outcome": "resolve", "root_cause": e["root_cause"], "remediation": e["remediation"], "summary": "ok"}
        self.assertTrue(score(it, rep)[0])

if __name__ == "__main__":
    unittest.main()
