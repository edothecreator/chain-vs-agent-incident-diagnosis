import type {
  BatchSummary, BatchView, Plan, PlanPreview, Backends, Benchmark, Config, Ev, RealRun, Reconcile, Results, RunConfig, RunResult, StreamResult, SweepResult,
} from "./types";

export const API = process.env.NEXT_PUBLIC_API ?? "http://localhost:8000";

async function j<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let detail = await r.text();
    try { detail = JSON.parse(detail).detail ?? detail; } catch { /* plain text */ }
    throw new Error(`${r.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
  return r.json();
}
const post = (path: string, body: unknown) =>
  fetch(`${API}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const defaultConfig: Config = {
  system: "agentic", router: true, verifier: true, guard: true, budget: 8, retries: 2, tau: 0.6, scale: 1, seed: 0, backend: "mock",
};

export const getBenchmark = () => fetch(`${API}/api/benchmark`).then(j<Benchmark>);
export const getBackends = (model?: string) =>
  fetch(`${API}/api/backends${model ? `?model=${encodeURIComponent(model)}` : ""}`).then(j<Backends>);
export const runItem = (id: string, cfg: Partial<Config>) => post(`/api/run?item_id=${id}`, { ...defaultConfig, ...cfg }).then(j<RunResult>);
export const sweep = (cfg: Partial<Config> & { seeds: number }) => post("/api/sweep", { ...defaultConfig, ...cfg }).then(j<SweepResult>);
export const getResults = () => fetch(`${API}/api/results`).then(j<Results>);
export const getRows = () => fetch(`${API}/api/rows`).then(j<{ rows: Record<string, string>[] }>);
export const getReconcile = (recompute: boolean) => fetch(`${API}/api/reconcile?recompute=${recompute}`).then(j<Reconcile>);
export const getRealRuns = () => fetch(`${API}/api/real-runs`).then(j<{ runs: RealRun[]; prompt_version: number }>);
export const cancelRun = (runId: string) => post(`/api/cancel?run_id=${encodeURIComponent(runId)}`, {}).then(j<{ cancelled: boolean }>);

export type StreamMsg =
  | { type: "start"; run_id: string; backend: string }
  | { type: "event"; event: Ev }
  | ({ type: "result" } & StreamResult)
  | { type: "error"; message: string }
  | { type: "cancelled" };

/**
 * Run one pipeline through the streaming endpoint. Resolves when the stream ends.
 * Exactly one terminal callback fires: a server terminal message, or onError if the stream
 * closes without one (interruption). Aborting through `signal` fires nothing; the caller owns that state.
 */
export async function streamRun(
  itemId: string, runId: string, cfg: Partial<RunConfig>, signal: AbortSignal, onMsg: (m: StreamMsg) => void,
): Promise<void> {
  let terminal = false;
  const emit = (m: StreamMsg) => {
    if (m.type === "result" || m.type === "error" || m.type === "cancelled") terminal = true;
    onMsg(m);
  };
  try {
    const res = await fetch(`${API}/api/run/stream?item_id=${itemId}&run_id=${encodeURIComponent(runId)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...defaultConfig, ...cfg }), signal,
    });
    if (!res.ok || !res.body) {
      await j(res); // throws with the API's explanation
      throw new Error("empty response body");
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        for (const line of block.split("\n")) if (line.startsWith("data: ")) emit(JSON.parse(line.slice(6)) as StreamMsg);
      }
    }
    if (!terminal) emit({ type: "error", message: "The stream closed before the run reported a result (connection interrupted)." });
  } catch (e) {
    if (signal.aborted) return;
    if (!terminal) emit({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

export const previewBatch = (p: Plan) => post("/api/batch/preview", p).then(j<PlanPreview>);
export const createBatch = (p: Plan) => post("/api/batch", p).then(j<{ batch_id: string }>);
export const resumeBatch = (id: string) => post(`/api/batch/${id}/resume`, {}).then(j<{ batch_id: string }>);
export const cancelBatch = (id: string) => post(`/api/batch/${id}/cancel`, {}).then(j<{ cancelling: boolean; note: string }>);
export const getBatch = (id: string) => fetch(`${API}/api/batch/${id}`).then(j<BatchView>);
export const listBatches = () => fetch(`${API}/api/batches`).then(j<{ batches: BatchSummary[]; active: string | null }>);
