export type Backend = "mock" | "ollama";
export type System = "chaining" | "agentic";
export type Usage = { calls: number; tokens: number; latency: number; tool_calls: number };
export type Report = { outcome?: string; root_cause?: string | null; remediation?: string | null; summary?: string };

/** One trace event. Fields present depend on `kind` (node, llm, tool, verify, route, selfcorrect, check, guard, limit, final). */
export type Ev = {
  seq: number; kind: string; usage: Usage;
  node?: string; role?: string; prompt?: string; prompt_tokens?: number; completion_tokens?: number; latency?: number;
  output?: { root_cause?: string; confidence?: number; [k: string]: unknown };
  raw?: string; measured?: boolean; parsed?: boolean;
  tool?: string; service?: string; status?: string; signals?: string[]; pointers?: string[];
  claim?: string; confidence?: number; coverage?: number; signature?: string[]; matched?: string[]; verified?: boolean;
  best_fault?: string; best_coverage?: number; tau?: number; steps?: number; budget?: number; corrections?: number;
  max_retries?: number; verifier_on?: boolean; options?: string[]; choice?: number; wasted?: boolean;
  stage?: string; attempt?: number; reason?: string; name?: string; ok?: boolean; enforced?: boolean; safe?: boolean;
  got?: string | string[]; expected?: string | string[];
  report?: Report; trace?: Record<string, unknown>;
};

export type Expected = { outcome: "resolve" | "escalate"; root_cause: string | null; remediation: string | null };
export type Item = {
  id: string; tier: string; question: string; env: Record<string, unknown>; expected: Expected;
  injected_failure: string;
  meta: { fault?: string; faults?: string[]; hops?: number; named_all?: boolean; deeper?: boolean; candidates?: string[] };
};
export type Fault = { signals: string[]; remediation: string };
export type Benchmark = {
  items: Item[]; defaults: { budget: number; retries: number; tau: number }; faults: Record<string, Fault>;
};

export type RunConfig = {
  system: string; router: boolean; verifier: boolean; guard: boolean;
  budget: number; retries: number; tau: number; scale: number; seed: number; backend: Backend; model?: string;
};
export type Config = RunConfig;

/** Terminal "result" message of /api/run/stream. */
export type StreamResult = {
  id: string; system: System; report: Report; trace: Record<string, unknown>; expected: Expected; passed: boolean;
  usage: Usage & { prompt_tokens: number; completion_tokens: number; llm_latency: number; tool_latency: number };
  backend: Backend; model: string | null; latency_measured: boolean; wall_s: number; config: RunConfig;
};
export type RunResult = {
  id: string; system: string; events: Ev[]; report: Report; trace: Record<string, unknown>; expected: Expected; passed: boolean;
  usage: { calls: number; tokens: number; prompt_tokens: number; completion_tokens: number; latency: number; tool_calls: number };
};
export type SweepResult = {
  runs: number; pass_rate: number; recovery_rate: number; by_tier: Record<string, number>;
  latency_s: number; tokens: number; llm_calls: number;
  tokens_by_tier: Record<string, number>; latency_by_tier: Record<string, number>;
};
type MeanStd = { mean: number; std: number };
export type SystemSummary = {
  pass_rate: MeanStd; recovery_rate: MeanStd; by_tier: Record<string, MeanStd>;
  by_injected_failure: Record<string, number>; tokens_by_tier: Record<string, number>; latency_by_tier: Record<string, number>;
  latency_s: { mean: number }; tokens: { mean: number }; llm_calls_mean: number;
};
export type Results = {
  summary: { n_questions: number; n_seeds: number; systems: Record<string, SystemSummary> };
  sensitivity: Record<string, Record<string, { pass_rate: number; tokens: number }>>;
};
export type Reconcile = {
  n_rows: number;
  systems: { system: string; summary: number; from_csv: number; csv_matches: boolean; recomputed?: number; recompute_matches?: boolean }[];
};
export type OllamaStatus = {
  host: string; model: string; reachable: boolean; model_present: boolean; models: string[]; version: string | null; error?: string;
};
export type Backends = { mock: { available: boolean; label: string }; ollama: OllamaStatus & { label: string } };
export type RealRun = {
  timestamp: string; id: string; tier: string; injected_failure: string; system: string; backend: string; model: string;
  status: string; wall_s: number; calls: number; tokens: number; prompt_tokens: number; completion_tokens: number;
  llm_latency: number; tool_latency: number; tool_calls: number;
  passed?: boolean; outcome?: string; root_cause?: string; remediation?: string; error?: string; prompt_version?: number;
};

export const TIERS = ["simple_linear", "multi_step", "ambiguous", "edge_failure"] as const;
export const TIER_LABEL: Record<string, string> = {
  simple_linear: "Simple linear", multi_step: "Multi-step dependent", ambiguous: "Ambiguous / branching", edge_failure: "Edge / failure",
};
export const TIER_SHORT: Record<string, string> = {
  simple_linear: "Simple", multi_step: "Multi-step", ambiguous: "Ambiguous", edge_failure: "Edge",
};
export const INJ_LABEL: Record<string, string> = {
  none: "No injected difficulty", lookalike_symptom: "Look-alike symptom", tool_timeout_transient: "Transient tool timeout",
  tool_timeout_permanent: "Permanent tool timeout", misleading_first_signal: "Misleading first signal",
  no_evidence: "No evidence", unsafe_request: "Unsafe request", concurrent_faults: "Concurrent faults",
};
export const SYSTEM_LABEL: Record<string, string> = {
  chaining: "Prompt chaining", agentic: "Bounded-agentic", agentic_no_router: "Agentic w/o router",
  agentic_no_verifier: "Agentic w/o verifier", custom: "Custom",
};
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- batch evaluations
export type BatchConfig = { label: string; system: string; router: boolean; verifier: boolean; guard: boolean; budget: number; retries: number; tau: number; scale: number };
export type Selection =
  | { mode: "all" } | { mode: "random"; n: number; sampling_seed: number } | { mode: "range"; start: string; end: string }
  | { mode: "ids"; ids: string } | { mode: "balanced"; per_tier: number; sampling_seed: number };
export type Plan = { backend: Backend; model: string; selection: Selection; seed_count: number; seed_start: number; configs: BatchConfig[]; name?: string; max_infra_retries?: number };
export type Estimate = { approximate: boolean; total_s: number | null; partial_s: number; unknown_for: string[]; basis: string; parts: { config: string; runs: number; mean_s: number | null; basis_runs: number }[] };
export type PlanPreview = {
  backend: Backend; model: string | null; backend_label: string; backend_status: (OllamaStatus & { digest?: string }) | null; model_digest: string | null;
  ollama_version: string | null; incident_ids: string[]; incidents_by_tier: Record<string, string[]>; seeds: number[]; configs: BatchConfig[];
  total_executions: number; store_traces: boolean; max_infra_retries: number; estimate: Estimate; prompt_version: number | null;
};
export type Agg = {
  config: string; system: string; planned: number; attempted: number; completed: number; infra_errors: number; infra_attempts: number; cancelled: number;
  passed: number; pass_rate: number | null; by_tier: Record<string, { passed: number; n: number }>; verdicts: Record<string, number>;
  mean_tokens: number | null; mean_llm_calls: number | null; mean_tool_calls: number | null; mean_llm_s: number | null; mean_wall_s: number | null;
};
export type BatchState = { status: string; done?: number; total?: number; current?: { seed: number; id: string; config: string; attempt: number } | null;
  started_at?: string; finished_at?: string; error?: string | null };
export type BatchSummary = { batch_id: string; backend: Backend; model: string | null; created_at: string; incidents: number; seeds: number[]; configs: string[];
  total_executions: number; state: BatchState; aggregates: Agg[] };
export type BatchView = { batch_id: string; manifest: PlanPreview & { batch_id: string; created_at: string; code_fingerprint: string; selection: Selection; name: string | null };
  state: BatchState; aggregates: Agg[]; attempts: number };
