# From Prompt Chaining to Bounded Agentic Workflows

Automated cloud and DevSecOps incident diagnosis and remediation: a static prompt-chaining pipeline compared with a
hybrid bounded-agentic workflow (router, verifier, self-correction, policy guard, escalation under explicit bounds).

Authors: Mohamed ELKHANFAF, Mouad MODNIBI, Mossaab SADKI.

| Path | Content |
|---|---|
| `paper/` | IEEE conference paper (`main.tex`, `references.bib`, `main.pdf`) |
| `src/` | Pipelines (`chaining_baseline.py`, `agentic_workflow.py`), LLM client, benchmark generator, evaluation |
| `data/benchmark_100.jsonl` | 110 synthetic incidents in four tiers |
| `results/` | Published simulated results, real-model runs, batch evaluations |
| `real_llm_evaluation_20.txt` | Preliminary real-model evaluation (qwen3:1.7b, 20 incidents) |
| `site/` | Local experiment console (FastAPI + Next.js) |
| `tests/` | Pipeline, API, streaming, batch and browser tests |

## Two kinds of results

* **Published (paper):** simulated LLM, 110 incidents x 5 seeds. `results/summary_metrics.json`.
* **Preliminary real-model evaluation:** Qwen3 1.7B through local Ollama on 20 randomly selected synthetic incidents,
  balanced across four tiers, one seed, simulated tools. See `real_llm_evaluation_20.txt` and
  `results/batches/real_llm_eval_20/`. It is not the 110-question benchmark result.

## Reproduce

```
pip install -r requirements.txt
python src/generate_benchmark.py        # data/benchmark_100.jsonl
python src/evaluate.py --sweep          # results/ (simulated LLM, offline)
python src/make_tables.py               # paper/tables/
cd paper && pdflatex main && bibtex main && pdflatex main && pdflatex main
```

Experiment console and real-model runs: see `site/README.md` (needs Node.js; Ollama for real-model mode).

The ten reviewed papers are cited in `paper/references.bib` with their arXiv IDs; the PDFs are not redistributed here.
