"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useBackend } from "@/components/BackendProvider";
import { Bars, SERIES } from "@/components/charts";
import { Btn, Field, Loading, Notice, Panel, Pill, Spinner, inputCls } from "@/components/ui";
import { cancelBatch, createBatch, getBatch, getResults, listBatches, previewBatch, resumeBatch } from "@/lib/api";
import { callBound } from "@/lib/trace";
import {
  SYSTEM_LABEL, TIER_SHORT, TIERS, errMsg,
  type Agg, type Backend, type BatchConfig, type BatchSummary, type BatchView, type PlanPreview, type Results, type Selection,
} from "@/lib/types";

type Variant = { router: boolean; verifier: boolean; guard: boolean; budget: number; retries: number; tau: number; scale: number };
const FULL: Variant = { router: true, verifier: true, guard: true, budget: 8, retries: 2, tau: 0.6, scale: 1 };
const PRESETS: { label: string; patch: Partial<Variant> }[] = [
  { label: "No router", patch: { router: false } }, { label: "No verifier", patch: { verifier: false } }, { label: "No guard", patch: { guard: false } },
  { label: "No guard + no verifier", patch: { guard: false, verifier: false } }, { label: "B = 2", patch: { budget: 2 } }, { label: "R = 0", patch: { retries: 0 } },
  { label: "τ = 1.0", patch: { tau: 1 } }, { label: "Model errors ×3", patch: { scale: 3 } },
];
const MODES: { v: Selection["mode"]; l: string }[] = [
  { v: "all", l: "All questions" }, { v: "random", l: "Random sample" }, { v: "balanced", l: "Balanced by tier" }, { v: "range", l: "ID range" }, { v: "ids", l: "Explicit IDs" },
];

function variantLabel(v: Variant) {
  const parts = [!v.router && "no router", !v.verifier && "no verifier", !v.guard && "no guard", v.budget !== 8 && `B=${v.budget}`,
    v.retries !== 2 && `R=${v.retries}`, v.tau !== 0.6 && `τ=${v.tau}`, v.scale !== 1 && `err×${v.scale}`].filter(Boolean);
  return parts.length ? `Variant: ${parts.join(", ")}` : "Variant: same as full";
}
const fmtDur = (s: number | null | undefined) => (s == null ? "unknown" : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const pct = (a: Agg) => (a.pass_rate == null ? "—" : `${a.pass_rate.toFixed(1)}%`);

function Toggle({ label, v, on, disabled }: { label: string; v: boolean; on: (b: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center justify-between gap-3 py-1 text-[12.5px] text-fg-2">
      {label}
      <button type="button" role="switch" aria-checked={v} aria-label={label} disabled={disabled} onClick={() => on(!v)}
        className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-50 ${v ? "border-teal/60 bg-teal/80" : "border-line-strong bg-surface-3"}`}>
        <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-fg transition-all ${v ? "left-[18px]" : "left-0.5"}`} />
      </button>
    </label>
  );
}
function Slider({ label, v, min, max, step, on, fmt = String, disabled }: { label: string; v: number; min: number; max: number; step: number; on: (n: number) => void; fmt?: (n: number) => string; disabled?: boolean }) {
  return (
    <label className="block py-0.5">
      <span className="flex justify-between text-[12px]"><span className="text-fg-2">{label}</span><span className="font-mono tabular">{fmt(v)}</span></span>
      <input type="range" min={min} max={max} step={step} value={v} disabled={disabled} onChange={(e) => on(Number(e.target.value))} className="w-full" aria-label={label} />
    </label>
  );
}

function AggTable({ aggs, real }: { aggs: Agg[]; real: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] text-[12px]" data-testid="agg">
        <thead><tr className="text-left text-[11px] text-muted">
          {["Configuration", "Completed", "Pass", ...TIERS.map((t) => TIER_SHORT[t]), "Verdicts (CR/CE/IR/IE)", "Tokens", "LLM calls", "Tools", real ? "LLM s (measured)" : "LLM s (sim)", "Wall s", "Infra errors"].map((h, i) => (
            <th key={h} className={`px-3 py-2 font-medium ${i ? "text-right" : ""}`}>{h}</th>))}
        </tr></thead>
        <tbody className="font-mono tabular">
          {aggs.map((a) => (
            <tr key={a.config} className="border-t border-line">
              <td className="px-3 py-1.5 font-sans text-fg">{a.config}</td>
              <td className="px-3 text-right">{a.completed}/{a.planned}</td>
              <td className="px-3 text-right text-teal" data-testid="agg-pass">{a.passed}/{a.completed} · {pct(a)}</td>
              {TIERS.map((t) => <td key={t} className="px-3 text-right">{a.by_tier[t].n ? `${a.by_tier[t].passed}/${a.by_tier[t].n}` : "—"}</td>)}
              <td className="px-3 text-right">{["correct_resolution", "correct_escalation", "incorrect_resolution", "incorrect_escalation"].map((k) => a.verdicts[k]).join(" / ")}</td>
              <td className="px-3 text-right">{a.mean_tokens?.toFixed(0) ?? "—"}</td><td className="px-3 text-right">{a.mean_llm_calls?.toFixed(2) ?? "—"}</td>
              <td className="px-3 text-right">{a.mean_tool_calls?.toFixed(2) ?? "—"}</td><td className="px-3 text-right">{a.mean_llm_s?.toFixed(2) ?? "—"}</td>
              <td className="px-3 text-right">{a.mean_wall_s?.toFixed(2) ?? "—"}</td>
              <td className={`px-3 text-right ${a.infra_errors ? "text-red" : ""}`}>{a.infra_errors}{a.infra_attempts > a.infra_errors ? ` (${a.infra_attempts} attempts)` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-3 py-2 text-[11px] text-muted">CR correct resolution · CE correct escalation · IR incorrect resolution · IE incorrect escalation. Means over completed runs only; infrastructure errors are not scored.</p>
    </div>
  );
}

export default function Lab() {
  const { model, ollamaReady, status } = useBackend();
  const [backend, setBackend] = useState<Backend>("mock");
  const [mode, setMode] = useState<Selection["mode"]>("all");
  const [n, setN] = useState(20);
  const [perTier, setPerTier] = useState(5);
  const [samplingSeed, setSamplingSeed] = useState(2026);
  const [range, setRange] = useState({ start: "Q001", end: "Q030" });
  const [ids, setIds] = useState("Q001, Q040, Q097");
  const [seedCount, setSeedCount] = useState(1);
  const [seedStart, setSeedStart] = useState(0);
  const [useChain, setUseChain] = useState(true);
  const [useFull, setUseFull] = useState(true);
  const [useVariant, setUseVariant] = useState(false);
  const [variant, setVariant] = useState<Variant>(FULL);
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [planErr, setPlanErr] = useState<string | null>(null);
  const [confirmReal, setConfirmReal] = useState(false);
  const [batches, setBatches] = useState<BatchSummary[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const [view, setView] = useState<BatchView | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pub, setPub] = useState<Results | null>(null);
  const setV = (p: Partial<Variant>) => setVariant((v) => ({ ...v, ...p }));

  const selection: Selection = useMemo(() => {
    switch (mode) {
      case "random": return { mode, n, sampling_seed: samplingSeed };
      case "balanced": return { mode, per_tier: perTier, sampling_seed: samplingSeed };
      case "range": return { mode, start: range.start.trim().toUpperCase(), end: range.end.trim().toUpperCase() };
      case "ids": return { mode, ids };
      default: return { mode: "all" };
    }
  }, [mode, n, perTier, samplingSeed, range, ids]);
  const configs: BatchConfig[] = useMemo(() => [
    ...(useChain ? [{ label: "Prompt chaining", system: "chaining", ...FULL }] : []),
    ...(useFull ? [{ label: "Bounded-agentic", system: "agentic", ...FULL }] : []),
    ...(useVariant ? [{ label: variantLabel(variant), system: "custom", ...variant }] : []),
  ], [useChain, useFull, useVariant, variant]);
  const plan = useMemo(() => ({ backend, model, selection, seed_count: seedCount, seed_start: seedStart, configs }), [backend, model, selection, seedCount, seedStart, configs]);

  // live plan preview (debounced)
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (!configs.length) { setPreview(null); setPlanErr("Choose at least one configuration."); return; }
      previewBatch(plan).then((p) => { setPreview(p); setPlanErr(null); }).catch((e) => { setPreview(null); setPlanErr(errMsg(e)); });
    }, 250);
    return () => window.clearTimeout(t);
  }, [plan, configs.length]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- a changed plan needs a fresh confirmation
  useEffect(() => { setConfirmReal(false); }, [plan]);

  const refreshList = useCallback(() => listBatches().then((r) => { setBatches(r.batches); setActive(r.active); return r; }).catch((e) => { setErr(errMsg(e)); return null; }), []);
  useEffect(() => { getResults().then(setPub).catch(() => {}); void refreshList(); }, [refreshList]);
  useEffect(() => {   // show the newest batch when nothing is selected
    if (!viewId && batches?.length) setViewId(batches[0].batch_id); // eslint-disable-line react-hooks/set-state-in-effect -- default selection
  }, [batches, viewId]);
  // poll the viewed batch, faster while it runs
  useEffect(() => {
    if (!viewId) return;
    let stop = false; let timer = 0;
    const tick = async () => {
      try {
        const v = await getBatch(viewId);
        if (stop) return;
        setView(v);
        if (v.state.status === "running") timer = window.setTimeout(tick, 1000);
        else void refreshList();
      } catch (e) { if (!stop) setErr(errMsg(e)); }
    };
    void tick();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [viewId, refreshList, active]);

  const real = backend === "ollama";
  const canStart = !!preview && !busy && !active && configs.length > 0 && (!real || (ollamaReady && confirmReal));
  async function start() {
    setBusy(true); setErr(null);
    try { const r = await createBatch(plan); setViewId(r.batch_id); await refreshList(); setActive(r.batch_id); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function resume(id: string) {
    setErr(null);
    try { await resumeBatch(id); setViewId(id); setActive(id); await refreshList(); } catch (e) { setErr(errMsg(e)); }
  }
  async function cancel(id: string) { try { await cancelBatch(id); } catch (e) { setErr(errMsg(e)); } }

  const running = view?.state.status === "running";
  const prog = view ? (view.state.done ?? 0) / Math.max(1, view.state.total ?? view.manifest.total_executions) : 0;
  const chart = view ? TIERS.map((t) => Object.fromEntries([["tier", TIER_SHORT[t]], ...view.aggregates.map((a) => [a.config, a.by_tier[t].n ? Math.round((1000 * a.by_tier[t].passed) / a.by_tier[t].n) / 10 : undefined])])) : [];
  const colors = [SERIES.chaining, SERIES.agentic, SERIES.third, SERIES.fourth];
  const S = pub?.summary.systems;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[17px] font-semibold tracking-tight">Ablation lab</h1>
          <p className="mt-0.5 max-w-[85ch] text-[12.5px] text-muted">Plan a batch: incidents, seeds and configurations, on the simulator or on the local model. Batches run one at a time, sequentially, and every finished run is saved immediately under <span className="font-mono">results/batches/</span>, so an interrupted batch can be resumed.</p>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Panel title="Run plan">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <Field label="Backend">
                <div className="grid grid-cols-2 gap-1 rounded-md border border-line-strong bg-surface-2 p-0.5" role="radiogroup" aria-label="Batch backend">
                  {(["mock", "ollama"] as Backend[]).map((b) => (
                    <button key={b} role="radio" aria-checked={backend === b} onClick={() => setBackend(b)}
                      className={`rounded px-2 py-1.5 text-left text-[12px] ${backend === b ? "bg-surface-3 text-fg" : "text-muted hover:text-fg"}`}>
                      <span className="block font-medium">{b === "mock" ? "Simulated LLM" : `Ollama · ${model}`}</span>
                      <span className="block text-[10.5px] text-muted">{b === "mock" ? "exploratory, instant" : "real-model evaluation"}</span>
                    </button>
                  ))}
                </div>
              </Field>
              {real && !ollamaReady && <Notice tone="red" title="Ollama is not usable from the API">{status?.ollama.error ?? "Checking…"} No fallback to the simulator.</Notice>}
              <Field label="Incidents">
                <select value={mode} onChange={(e) => setMode(e.target.value as Selection["mode"])} className={inputCls} aria-label="Selection mode">
                  {MODES.map((m) => <option key={m.v} value={m.v}>{m.l}</option>)}
                </select>
              </Field>
              <div className="flex flex-wrap gap-2">
                {mode === "random" && <Field label="Count"><input type="number" min={1} max={110} value={n} onChange={(e) => setN(Number(e.target.value))} className={`${inputCls} w-20`} aria-label="Sample size" /></Field>}
                {mode === "balanced" && <Field label="Per tier"><input type="number" min={1} max={25} value={perTier} onChange={(e) => setPerTier(Number(e.target.value))} className={`${inputCls} w-20`} aria-label="Incidents per tier" /></Field>}
                {(mode === "random" || mode === "balanced") && <Field label="Sampling seed"><input type="number" value={samplingSeed} onChange={(e) => setSamplingSeed(Number(e.target.value))} className={`${inputCls} w-24`} aria-label="Sampling seed" /></Field>}
                {mode === "range" && <>
                  <Field label="From"><input value={range.start} onChange={(e) => setRange({ ...range, start: e.target.value })} className={`${inputCls} w-20 font-mono`} aria-label="Range start" /></Field>
                  <Field label="To"><input value={range.end} onChange={(e) => setRange({ ...range, end: e.target.value })} className={`${inputCls} w-20 font-mono`} aria-label="Range end" /></Field>
                </>}
                {mode === "ids" && <Field label="Question IDs (comma or space separated)" className="w-full"><textarea value={ids} onChange={(e) => setIds(e.target.value)} rows={2} className={`${inputCls} h-auto py-1 font-mono`} aria-label="Question IDs" /></Field>}
              </div>
              <div className="flex gap-2">
                <Field label="Seeds"><input type="number" min={1} max={5} value={seedCount} onChange={(e) => setSeedCount(Number(e.target.value))} className={`${inputCls} w-16`} aria-label="Seed count" /></Field>
                <Field label="First seed"><input type="number" min={0} value={seedStart} onChange={(e) => setSeedStart(Number(e.target.value))} className={`${inputCls} w-16`} aria-label="First seed" /></Field>
              </div>
              {real && seedCount > 1 && <p className="text-[11px] text-amber">Ollama runs at temperature 0: extra seeds mostly repeat the same calls.</p>}
            </div>
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-muted">Configurations</div>
              <Toggle label="Prompt chaining" v={useChain} on={setUseChain} />
              <Toggle label="Bounded-agentic (full: B=8, R=2, τ=0.6)" v={useFull} on={setUseFull} />
              <Toggle label="Custom variant" v={useVariant} on={setUseVariant} />
              {useVariant && (
                <div className="rounded-md border border-line bg-surface-2 p-2.5">
                  <div className="mb-1.5 flex flex-wrap gap-1">
                    {PRESETS.map((p) => (
                      <button key={p.label} onClick={() => setVariant({ ...FULL, ...p.patch })} className="h-6 rounded border border-line-strong px-1.5 text-[11px] text-fg-2 hover:bg-surface-3">{p.label}</button>
                    ))}
                  </div>
                  <Toggle label="Router" v={variant.router} on={(b) => setV({ router: b })} />
                  <Toggle label="Verifier" v={variant.verifier} on={(b) => setV({ verifier: b })} />
                  <Toggle label="Guard" v={variant.guard} on={(b) => setV({ guard: b })} />
                  <Slider label="Step budget B" v={variant.budget} min={0} max={12} step={1} on={(x) => setV({ budget: x })} />
                  <Slider label="Retries R" v={variant.retries} min={0} max={4} step={1} on={(x) => setV({ retries: x })} />
                  <Slider label="Threshold τ" v={variant.tau} min={0.3} max={1} step={0.05} on={(x) => setV({ tau: x })} fmt={(x) => x.toFixed(2)} />
                  <Slider label="Simulated error scale (simulator only)" v={variant.scale} min={0.5} max={3} step={0.5} on={(x) => setV({ scale: x })} fmt={(x) => `×${x}`} disabled={real} />
                  <p className="text-[11px] text-muted">At most {callBound(variant.budget, variant.retries, variant.guard)} LLM calls per run. &ldquo;No guard&rdquo; alone barely changes simulated scores: the runbook check still escalates destructive actions.</p>
                </div>
              )}
            </div>
          </div>
        </Panel>

        <Panel title="Before you start" aside={preview ? <Pill tone={real ? "amber" : "blue"}>{real ? "Real model" : "Simulated"}</Pill> : undefined}>
          {planErr ? <Notice tone="red" title="The plan is not valid">{planErr}</Notice> : !preview ? <Loading label="Computing the plan…" /> : (
            <div className="space-y-2.5 text-[12.5px]" data-testid="plan">
              <dl className="grid grid-cols-[8.5rem_1fr] gap-x-2 gap-y-1">
                <dt className="text-muted">Backend</dt><dd>{preview.backend_label}</dd>
                {real && <><dt className="text-muted">Model</dt><dd className="font-mono text-[11.5px]">{preview.model} · {preview.model_digest?.slice(0, 12) ?? "digest unknown"} · Ollama {preview.ollama_version ?? "?"}</dd></>}
                <dt className="text-muted">Incidents</dt><dd><span className="font-mono">{preview.incident_ids.length}</span> <span className="text-muted">({TIERS.map((t) => `${TIER_SHORT[t]} ${preview.incidents_by_tier[t].length}`).join(" · ")})</span></dd>
                <dt className="text-muted">Seeds</dt><dd className="font-mono">{preview.seeds.join(", ")}</dd>
                <dt className="text-muted">Configurations</dt><dd>{preview.configs.map((c) => <div key={c.label}>{c.label}</div>)}</dd>
                <dt className="text-muted">Executions</dt><dd><span className="font-mono text-[14px] text-fg" data-testid="plan-total">{preview.total_executions}</span> <span className="text-muted">= {preview.incident_ids.length} × {preview.seeds.length} × {preview.configs.length}, sequential</span></dd>
                <dt className="text-muted">Estimated time</dt>
                <dd><span className="font-mono">≈ {fmtDur(preview.estimate.total_s ?? (preview.estimate.partial_s || null))}</span> <span className="text-muted">approximate</span>
                  <div className="text-[11px] text-muted">{preview.estimate.unknown_for.length ? `No measured runs yet for ${preview.estimate.unknown_for.join(", ")}; partial estimate. ` : ""}Basis: {preview.estimate.basis} ({preview.estimate.parts.map((p) => `${p.config}: ${p.basis_runs} runs, ${p.mean_s == null ? "?" : `${p.mean_s.toFixed(p.mean_s < 1 ? 3 : 1)} s`}`).join("; ")}).</div></dd>
                <dt className="text-muted">Saved</dt><dd className="text-muted">every run as it finishes{preview.store_traces ? ", with its full trace" : " (aggregates; traces off for the simulator)"} · infra errors retried {preview.max_infra_retries}×</dd>
              </dl>
              <details><summary className="text-[11.5px] text-muted underline decoration-dotted">Show the {preview.incident_ids.length} selected IDs</summary>
                <p className="mt-1 font-mono text-[11px] leading-relaxed break-words text-fg-2" data-testid="plan-ids">{preview.incident_ids.join(" ")}</p></details>
              {real && (
                <label className="flex items-start gap-2 rounded-md border border-amber/35 bg-amber-dim/30 p-2 text-[12px]">
                  <input type="checkbox" checked={confirmReal} onChange={(e) => setConfirmReal(e.target.checked)} className="mt-0.5" aria-label="Confirm real-model batch" />
                  <span>Run {preview.total_executions} pipeline executions on the local model, one after another (≈ {fmtDur(preview.estimate.total_s ?? preview.estimate.partial_s)}). Expect high CPU/GPU load; you can cancel and resume.</span>
                </label>
              )}
              {active && <Notice tone="amber">Batch <span className="font-mono">{active}</span> is running; batches run one at a time.</Notice>}
              <Btn kind="primary" className="w-full" onClick={start} disabled={!canStart}>{busy ? <><Spinner /> Starting…</> : `Start ${preview.total_executions} executions`}</Btn>
              {err && <Notice tone="red">{err}</Notice>}
            </div>
          )}
        </Panel>
      </div>

      {/* ------------------------------------------------ selected batch */}
      {view && (
        <Panel title={<>Batch <span className="font-mono" data-testid="batch-id">{view.batch_id}</span></>} pad={false}
          aside={<span className="flex items-center gap-2"><Pill tone={view.manifest.backend === "mock" ? "blue" : "amber"}>{view.manifest.backend === "mock" ? "Exploratory · simulated" : `Real model · ${view.manifest.model}`}</Pill><span data-testid="batch-status">{view.state.status}</span></span>}>
          <div className="space-y-3 p-3.5">
            <div>
              <div className="mb-1 flex justify-between text-[12px]"><span className="text-fg-2">{running ? <span className="inline-flex items-center gap-2 text-blue"><Spinner /> Running {view.state.current ? <>· <span className="font-mono">{view.state.current.id}</span> · {view.state.current.config}{view.state.current.attempt > 1 ? ` · attempt ${view.state.current.attempt}` : ""}</> : ""}</span> : `Status: ${view.state.status}`}</span>
                <span className="font-mono tabular" data-testid="batch-progress">{view.state.done ?? 0} / {view.state.total ?? view.manifest.total_executions}</span></div>
              <div className="h-1.5 rounded-full bg-surface-3"><div className="h-full rounded-full bg-teal transition-[width]" style={{ width: `${100 * prog}%` }} /></div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
                {running && <Btn kind="danger" onClick={() => cancel(view.batch_id)} title="Cancel batch">Cancel</Btn>}
                {!running && (view.state.done ?? 0) < (view.state.total ?? 0) && <Btn onClick={() => resume(view.batch_id)} disabled={!!active} title="Resume batch">Resume ({(view.state.total ?? 0) - (view.state.done ?? 0)} left)</Btn>}
                <span>{view.manifest.incident_ids.length} incidents · seeds {view.manifest.seeds.join(", ")} · created {view.manifest.created_at.replace("T", " ").replace("+00:00", " UTC")} · code {view.manifest.code_fingerprint}</span>
                {view.state.error && <span className="text-red">Stopped: {view.state.error}</span>}
              </div>
            </div>
            {view.aggregates.some((a) => a.completed) ? <Bars data={chart} x="tier" yMax={100} unit="%" series={view.aggregates.map((a, i) => ({ key: a.config, color: colors[i % colors.length] }))} />
              : <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-line text-[12.5px] text-muted">{running ? "Waiting for the first completed run…" : "No completed runs."}</div>}
          </div>
          <AggTable aggs={view.aggregates} real={view.manifest.backend !== "mock"} />
        </Panel>
      )}

      {/* ------------------------------------------------ saved batches */}
      <Panel title="Saved batches" aside="results/batches/ · exploratory and real-model runs, never mixed into the published results" pad={false}>
        {batches === null ? <div className="px-3.5"><Loading /></div> : batches.length === 0 ? <p className="px-3.5 py-4 text-[12.5px] text-muted">No batches yet. Plan one above.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-[12px]" data-testid="batches">
              <thead><tr className="text-left text-[11px] text-muted">{["Batch", "Backend", "Incidents", "Seeds", "Configurations", "Progress", "Status", "Pass", ""].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.batch_id} className={`border-t border-line ${b.batch_id === viewId ? "bg-surface-2" : ""}`}>
                    <td className="px-3 py-1.5 font-mono"><button className="text-blue hover:underline" onClick={() => setViewId(b.batch_id)}>{b.batch_id}</button></td>
                    <td className="px-3">{b.backend === "mock" ? <Pill tone="blue">Simulated</Pill> : <Pill tone="amber">{b.model}</Pill>}</td>
                    <td className="px-3 font-mono">{b.incidents}</td><td className="px-3 font-mono">{b.seeds.join(",")}</td>
                    <td className="px-3 text-fg-2">{b.configs.join(" · ")}</td>
                    <td className="px-3 font-mono">{b.state.done ?? 0}/{b.total_executions}</td>
                    <td className={`px-3 ${b.state.status === "completed" ? "text-fg-2" : b.state.status === "running" ? "text-blue" : "text-amber"}`}>{b.state.status}</td>
                    <td className="px-3 font-mono text-[11.5px]">{b.aggregates.map((a) => `${a.passed}/${a.completed}`).join(" vs ")}</td>
                    <td className="px-3 text-right">{b.state.status !== "running" && (b.state.done ?? 0) < b.total_executions && <button className="text-blue hover:underline disabled:opacity-40" disabled={!!active} onClick={() => resume(b.batch_id)}>Resume</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Published reference" aside="results/summary_metrics.json · simulated LLM · 110 questions × 5 seeds" pad={false}>
        {!S ? <div className="px-3.5"><Loading /></div> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-[12px]">
              <thead><tr className="text-left text-[11px] text-muted">{["System", "Pass %", "Recovery %", "Tokens", "Latency (sim) s", "LLM calls"].map((h, i) => <th key={h} className={`px-3.5 py-2 font-medium ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
              <tbody className="font-mono tabular">{Object.entries(S).map(([k, v]) => (
                <tr key={k} className="border-t border-line"><td className="px-3.5 py-1.5 font-sans text-fg-2">{SYSTEM_LABEL[k] ?? k}</td>
                  <td className="px-3.5 text-right">{v.pass_rate.mean.toFixed(1)}</td><td className="px-3.5 text-right">{v.recovery_rate.mean.toFixed(1)}</td>
                  <td className="px-3.5 text-right">{v.tokens.mean.toFixed(0)}</td><td className="px-3.5 text-right">{v.latency_s.mean.toFixed(2)}</td><td className="px-3.5 text-right">{v.llm_calls_mean.toFixed(2)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
