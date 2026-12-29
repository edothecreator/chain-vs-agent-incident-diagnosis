# design.md

## Layout
- `src/knowledge.py`: fault catalogue (15 faults, 3 signals each), runbook, groups of look-alike faults, unsafe-request patterns.
- `src/llm.py`: `LLMClient` with `mock`, `openai`, `ollama`, `bedrock` backends, token and latency accounting.
- `src/tools.py`: `ToolEnv`, a simulated observability environment built from a benchmark item (logs, metrics, events, deploys), with timeouts and pointers to dependencies.
- `src/chaining_baseline.py`: decompose -> per-service evidence summaries -> diagnose -> remediate -> format. No feedback.
- `src/agentic_workflow.py`: triage guard -> bounded loop (diagnose, verify, route to the next tool) -> remediate with runbook check -> format with schema check; escalation when evidence is insufficient or budget is spent.
- `src/generate_benchmark.py`: seeded generator for `data/benchmark_100.jsonl`.
- `src/evaluate.py`: runs every system on every item and seed; writes CSV and JSON.
- `src/make_tables.py`: turns `summary_metrics.json` into `paper/tables/results.tex`.

## Bounded autonomy
The LLM proposes (diagnosis, next tool). A deterministic controller disposes: tool allow-list, step budget B=8, confidence threshold tau=0.6, signature verification, at most R=2 self-corrections per stage, mandatory escalation otherwise.

## Mock backend
The mock backend is a seeded stochastic simulator of an LLM. Each role has a per-call error probability (diagnose 0.10, remediate 0.05, format 0.03, route 0.08). Verification feedback halves the error probability on a retry. Token counts come from the real prompt and completion text; latency is simulated from token counts and tool latencies. Results from this backend validate the pipeline and the metrics; they are not real-LLM measurements.

## Benchmark
110 items: 30 simple, 30 multi-step, 25 ambiguous, 25 edge. Each item embeds its tool environment and expected outcome (`resolve` with root cause and remediation, or `escalate`).

## Metrics
Pass rate; simulated end-to-end latency; prompt+completion tokens; LLM calls; error-recovery rate = pass rate on ambiguous and edge items with an injected difficulty (timeout, empty result, misleading first signal, look-alike symptom). 5 seeds, mean and standard deviation across seeds. Ablations: no router, no verifier.
