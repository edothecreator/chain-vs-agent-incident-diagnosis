"""Driver for the preliminary 20-incident real-model evaluation (qwen3:1.7b via local Ollama).

Runs through the site API (the same batch runner the Ablation lab uses), so the API must be running on :8000.
Steps: freeze the plan -> save the selection -> create the batch (manifest written before any run) -> wait.
Re-running this script resumes an interrupted batch; completed runs are never repeated.

python scripts/run_real_eval_20.py
"""
from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API = "http://localhost:8000"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "results" / "real_llm_eval_20"
BATCH_ID = "real_llm_eval_20"
SAMPLING_SEED = 2026      # the Ablation lab's default sampling seed, fixed before any real-model run of this sample
EVALUATION_SEED = 0
PLAN = {
    "name": BATCH_ID, "backend": "ollama", "model": "qwen3:1.7b",
    "selection": {"mode": "balanced", "per_tier": 5, "sampling_seed": SAMPLING_SEED},
    "seed_count": 1, "seed_start": EVALUATION_SEED,
    "configs": [{"label": "Prompt chaining", "system": "chaining"}, {"label": "Bounded-agentic", "system": "agentic"}],
    "max_infra_retries": 1, "store_traces": True,
}


def call(path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(API + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="GET" if body is None else "POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{path}: HTTP {e.code}: {e.read().decode()}") from e


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    existing = {b["batch_id"]: b for b in call("/api/batches")["batches"]}
    if BATCH_ID in existing:
        st = existing[BATCH_ID]["state"]
        print(f"batch exists: {st['status']} {st.get('done')}/{st.get('total')}")
        if st["status"] not in ("completed", "running"):
            print("resuming:", call(f"/api/batch/{BATCH_ID}/resume", {}))
    else:
        plan = call("/api/batch/preview", PLAN)
        if not (plan["backend_status"]["reachable"] and plan["backend_status"]["model_present"]):
            raise SystemExit(f"Ollama not usable: {plan['backend_status']}")
        selection = {
            "saved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "sampling": {"method": "balanced random sample, 5 distinct incidents per tier, tiers drawn in benchmark order "
                                   "(simple_linear, multi_step, ambiguous, edge_failure) from one random.Random(sampling_seed)",
                         "sampling_seed": SAMPLING_SEED, "independent_of_outcomes": True},
            "evaluation_seed": EVALUATION_SEED, "incident_ids": plan["incident_ids"], "incidents_by_tier": plan["incidents_by_tier"],
            "code_fingerprint": plan["code_fingerprint"]["combined"], "model": plan["model"], "model_digest": plan["model_digest"],
            "ollama_version": plan["ollama_version"],
        }
        (OUT / "selection.json").write_text(json.dumps(selection, indent=1), encoding="utf-8")   # saved before any run
        print("selection saved:", json.dumps(plan["incidents_by_tier"]))
        print("estimate (approximate):", plan["estimate"]["total_s"], "s")
        print("created:", call("/api/batch", PLAN))
    t0, last = time.time(), None
    while True:
        v = call(f"/api/batch/{BATCH_ID}")
        st = v["state"]
        line = f"{st['status']} {st.get('done')}/{st.get('total')} {st.get('current') or ''}"
        if line != last:
            print(f"[{time.time() - t0:6.0f}s] {line}", flush=True)
            last = line
        if st["status"] != "running":
            break
        time.sleep(3)
    print(json.dumps(v["aggregates"], indent=1))


if __name__ == "__main__":
    sys.exit(main())

