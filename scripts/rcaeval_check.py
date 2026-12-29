"""Verify and summarise the local RCAEval download (external/rcaeval).

python scripts/rcaeval_check.py
Checks that every case in cases.parquet has its telemetry folder, and prints counts by suite, system and fault.
"""
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent / "external" / "rcaeval"
idx = pd.read_parquet(ROOT / "cases.parquet")
dirs = {p.name: p for p in ROOT.iterdir() if p.is_dir() and not p.name.startswith(".")}
missing = [c for c in idx["case"] if c not in dirs]
size = sum(f.stat().st_size for f in ROOT.rglob("*") if f.is_file())

print(f"RCAEval at {ROOT}")
print(f"cases indexed: {len(idx)}   case folders present: {len(set(idx['case']) & set(dirs))}   missing: {len(missing)}")
print(f"size on disk: {size / 1e9:.2f} GB")
print("\ncases by suite and system:")
print(idx.pivot_table(index="suite", columns="system_name", values="case", aggfunc="count", fill_value=0).to_string())
print("\nfault types:")
print(idx.groupby(["suite", "fault"]).size().rename("cases").reset_index().to_string(index=False))
print("\nmodalities:", f"logs in {int(idx.has_logs.sum())} cases, traces in {int(idx.has_traces.sum())} cases, metrics in all")
ex = idx[idx.suite == "RE2"].iloc[0]
files = sorted(p.name for p in dirs.get(ex["case"], Path()).iterdir()) if ex["case"] in dirs else []
print(f"\nexample case {ex['case']}: root cause {ex['root_cause_service']} / {ex['fault']} ({ex['fault_description']}), files {files}")
if missing:
    print("\nMISSING:", missing[:20])
    raise SystemExit(1)
