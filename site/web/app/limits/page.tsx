const ITEMS: { title: string; body: string; tag: string }[] = [
  { tag: "Published results", title: "The LLM in the published results is simulated.",
    body: "Every published number comes from a seeded stochastic simulator with fixed per-call error rates (diagnose 0.10, remediate 0.05, format 0.03, route 0.12). Real models make correlated errors and malformed output. The published results show that the pipelines, the controller and the metrics behave as designed. They do not show how a real model performs." },
  { tag: "Published results", title: "Published latency is simulated.",
    body: "It is computed from token counts, a per-call base time, 0.25 s per tool call and 3 s per timeout. It ignores network variance, caching and parallelism." },
  { tag: "Method", title: "The verifier and the simulator share one fault catalogue.",
    body: "That favours the workflow. A deployment needs a curated runbook, and the verifier cannot catch a fault that is not in it." },
  { tag: "Benchmark", title: "The benchmark is synthetic.",
    body: "The 110 incidents come from templates with structured difficulty types. The agentic workflow scores 100% on three of the four tiers, which limits what the benchmark can separate." },
  { tag: "Known failure", title: "Concurrent faults are not detected.",
    body: "The verifier accepts the first fault whose signature is covered and never asks whether a second fault is present. All four such questions fail. In the arena, choose the “Known failure” example." },
  { tag: "Baseline", title: "The baseline has no guard or validators.",
    body: "A chain with a guard stage would handle unsafe requests. The “no router” ablation is the closest variant evaluated." },
  { tag: "Real model", title: "Ollama runs are single, exploratory runs of a 1.7B model.",
    body: "The arena can call qwen3:1.7b through Ollama. LLM latency and token counts are then measured, but tools remain simulated. The model also receives the catalogue knowledge the simulator encodes internally (fault signatures in diagnosis prompts, the runbook in remediation prompts), and loosely typed JSON fields are normalised. These runs are stored separately (results/real_model_runs.jsonl) and are not part of the published results." },
];

export default function Limits() {
  return (
    <div className="max-w-3xl">
      <h1 className="text-[17px] font-semibold tracking-tight">What this console does not prove</h1>
      <p className="mt-0.5 text-[12.5px] text-muted">The same limits are stated in the paper.</p>
      <ol className="mt-4 divide-y divide-line rounded-lg border border-line bg-surface">
        {ITEMS.map((it, i) => (
          <li key={it.title} className="grid grid-cols-[1.75rem_1fr] gap-x-2 px-4 py-3.5">
            <span className="pt-px font-mono text-[11.5px] text-faint">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[13.5px] font-semibold text-fg">{it.title}</h2>
                <span className="rounded border border-line-strong px-1.5 py-px text-[10.5px] text-muted">{it.tag}</span>
              </div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-2">{it.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
