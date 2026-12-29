# External dataset: RCAEval

Installed locally in `external/rcaeval/` (3.44 GB, not committed: `external/` is in `.gitignore`).

* Source: Hugging Face `phamquiluan/RCAEval` (Parquet copy of the benchmark); code at https://github.com/phamquiluan/RCAEval
* Paper: Pham, Zhang, Ha, Salim, Zhang, "RCAEval: A Benchmark for Root Cause Analysis of Microservice Systems with
  Telemetry Data", WWW 2025 Companion (arXiv:2412.17015). Dataset DOI: 10.5281/zenodo.14590730
* Licence: MIT (datasets and the authors' code)
* Content: 735 failure cases injected into three open-source microservice demo systems (Online Boutique, Sock Shop,
  Train Ticket). Each case has telemetry and a ground-truth root-cause service and fault type.
  - RE1: 375 cases, metrics only; faults cpu, mem, disk, delay, loss
  - RE2: 270 cases, metrics + logs (+ traces for Online Boutique and Train Ticket); adds socket faults
  - RE3: 90 cases, code-level faults (f1-f5), metrics + logs (+ traces)
* Layout: `cases.parquet` indexes every case; each case folder (e.g. `re2ob_checkoutservice_cpu_1/`) contains
  `metrics.parquet`, `inject_time.txt` and, where available, `logs.parquet` and `traces.parquet`.

Re-download: `python -c "from huggingface_hub import snapshot_download; snapshot_download('phamquiluan/RCAEval', repo_type='dataset', local_dir='external/rcaeval')"`
Verify: `python scripts/rcaeval_check.py`

Not yet connected to the pipelines: the cases provide raw telemetry and label the faulty service and fault type,
while our pipelines consume discrete signals and are also scored on a remediation action. Using RCAEval needs a
signal-extraction step and a scoring rule based on service + fault type.
