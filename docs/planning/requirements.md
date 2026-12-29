# requirements.md

## Goal
Research project comparing a static **Prompt Chaining** pipeline with a **Hybrid Bounded-Agentic** workflow for **Cloud & DevSecOps incident diagnosis and remediation**, with a reproducible evaluation and an IEEE conference paper.

## Functional requirements
- R1. Parse the 10 PDFs in `papers/` and record exact title, authors, year, venue or arXiv ID. Write only verified BibTeX entries to `paper/references.bib`.
- R2. Comparative analysis (method, strengths, limitations) of the 10 papers along the chaining to agentic progression, plus a synthesis of the research gap (predictability vs. adaptability, latency/token overhead, error propagation).
- R3. `src/chaining_baseline.py`: deterministic linear chain (decompose, sequential execution, format).
- R4. `src/agentic_workflow.py`: bounded-agentic workflow (chained stages, dynamic routing, tool/validation feedback, self-correction, escalation).
- R5. Backends selectable by environment variables: `mock` (default, deterministic), `openai` (any OpenAI-compatible endpoint), `ollama`, `bedrock`.
- R6. Mermaid diagram in `docs/architecture.md` and TikZ diagram in `paper/figures/architecture.tex`.
- R7. `data/benchmark_100.jsonl`: at least 105 questions in four tiers (simple linear, multi-step dependent, ambiguous/branching, edge/failure) with ground-truth criteria.
- R8. `src/evaluate.py` measures pass rate, latency, tokens, LLM calls and error-recovery rate; writes `results/benchmark_results.csv` and `results/summary_metrics.json`.
- R9. `paper/main.tex` in `IEEEtran` conference format with all required sections; result tables generated from `summary_metrics.json`.

## Non-functional requirements
- N1. Everything runs offline in mock mode without API keys.
- N2. Runs are reproducible from a seed.
- N3. No placeholder text in the paper; it compiles cleanly.
- N4. Honesty: results from the mock backend are labelled as simulated and are not claimed as real-LLM measurements.

## Assumptions
- The domain placeholder was unfilled; the example domain (Cloud & DevSecOps incident diagnosis and remediation) is used.
