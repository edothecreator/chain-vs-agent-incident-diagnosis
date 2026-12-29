# Experiment console (localhost)

Interactive evidence for the study. It runs the real pipelines from `../src` through a small FastAPI service.

```
pip install -r api/requirements.txt          # once
cd web && npm install                         # once
cd .. && .\start.ps1                          # API on :8000, site on :3000
```

| Page | Purpose |
|---|---|
| Arena | Both pipelines on one incident, side by side: execution diagram, trace-grounded explanation, evaluation, bounds, evidence and timeline. Backend: Simulated LLM or Ollama. |
| Ablation lab | Exploratory sweeps on all 110 questions (simulated LLM only), shown apart from the published reference. |
| Evidence | Published results (reconciliation, charts, raw rows with replay) and, separately, real-model runs. |
| Limits | What the console does not prove. |

## Real model (Ollama)

Select "Ollama · qwen3:1.7b" in the arena. The API checks connectivity from its own process (`GET /api/backends`) and refuses to run if
Ollama or the model is missing; it never falls back to the simulator. Set `OLLAMA_HOST` / `OLLAMA_MODEL` to change the target.
LLM latency and tokens are measured by Ollama; tools stay simulated. Each real run is appended to `results/real_model_runs.jsonl`.

## Run lifecycle

`POST /api/run/stream` streams one pipeline as server-sent events and always ends with exactly one terminal message
(`result`, `error` or `cancelled`). `POST /api/cancel?run_id=` stops a pipeline at its next step (an in-flight model call finishes first).
The arena tracks each pipeline as idle → running → completed / failed / cancelled, tags every stream with a run ID, and treats a stream that
closes without a terminal message as failed. Replaying a finished trace is a separate, labelled state.

## Tests

```
python -m unittest tests.test_pipeline       # pipeline unit tests
python tests/test_full.py                    # API: replays all 2,200 published rows, endpoints, error cases
python tests/test_stream.py [--ollama]       # streaming, cancellation, no-fallback; --ollama calls the real model
node tests/e2e_site.js [--ollama]            # browser: lifecycle, replay, scoring, failures, pages, widths
                                             # (needs servers running and: npm i playwright && npx playwright install chromium)
```
