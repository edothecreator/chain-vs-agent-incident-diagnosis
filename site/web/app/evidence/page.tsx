"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Bars, SERIES } from "@/components/charts";
import { Btn, Loading, Notice, Panel, Pill, Spinner, inputCls } from "@/components/ui";
import { getReconcile, getRealRuns, getResults, getRows } from "@/lib/api";
import { INJ_LABEL, SYSTEM_LABEL, TIER_SHORT, TIERS, errMsg, type RealRun, type Reconcile, type Results } from "@/lib/types";

const PAGE = 25;
const Mark = ({ ok }: { ok?: boolean }) => (ok === undefined ? <span className="text-faint">–</span> : ok ? <span className="text-teal">✓ match</span> : <span className="text-red">✗ mismatch</span>);

export default function Evidence() {
  const [res, setRes] = useState<Results | null>(null);
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [rec, setRec] = useState<Reconcile | null>(null);
  const [real, setReal] = useState<RealRun[] | null>(null);
  const [pv, setPv] = useState(2);
  const [showOld, setShowOld] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [realErr, setRealErr] = useState<string | null>(null);
  const [f, setF] = useState({ system: "all", tier: "all", inj: "all", passed: "all", seed: "all" });
  const [page, setPage] = useState(0);

  useEffect(() => {
    getResults().then(setRes).catch((e) => setErr(errMsg(e)));
    getRows().then((r) => setRows(r.rows)).catch((e) => setErr(errMsg(e)));
    getReconcile(false).then(setRec).catch((e) => setErr(errMsg(e)));
    getRealRuns().then((r) => { setReal(r.runs.slice().reverse()); setPv(r.prompt_version); }).catch((e) => setRealErr(errMsg(e)));
  }, []);

  const filtered = useMemo(() => (rows ?? []).filter((r) =>
    (f.system === "all" || r.system === f.system) && (f.tier === "all" || r.tier === f.tier) && (f.inj === "all" || r.injected_failure === f.inj) &&
    (f.passed === "all" || r.passed === f.passed) && (f.seed === "all" || r.seed === f.seed)), [rows, f]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const pageRows = filtered.slice(page * PAGE, page * PAGE + PAGE);

  const S = res?.summary.systems;
  const ver = (r: RealRun) => r.prompt_version ?? 1;
  const realShown = (real ?? []).filter((r) => showOld || ver(r) === pv);
  const oldCount = (real ?? []).filter((r) => ver(r) !== pv).length;
  const realStats = ["chaining", "agentic"].map((s) => {
    const rs = (real ?? []).filter((r) => r.system === s && ver(r) === pv && r.status === "completed");
    const uniq = new Set(rs.map((r) => r.id)).size;
    return { s, n: rs.length, uniq, pass: rs.filter((r) => r.passed).length,
      llm: rs.length ? rs.reduce((a, r) => a + r.llm_latency, 0) / rs.length : 0, tok: rs.length ? rs.reduce((a, r) => a + r.tokens, 0) / rs.length : 0 };
  });
  const cost = S ? TIERS.map((t) => ({ tier: TIER_SHORT[t], "Prompt chaining": S.chaining.tokens_by_tier[t], "Bounded-agentic": S.agentic.tokens_by_tier[t] })) : [];
  const lat = S ? TIERS.map((t) => ({ tier: TIER_SHORT[t], "Prompt chaining": S.chaining.latency_by_tier[t], "Bounded-agentic": S.agentic.latency_by_tier[t] })) : [];
  const inj = S ? Object.keys(S.chaining.by_injected_failure).map((k) => ({ d: (INJ_LABEL[k] ?? k).replace(" tool", "").replace("No injected difficulty", "None"), "Prompt chaining": S.chaining.by_injected_failure[k], "Bounded-agentic": S.agentic.by_injected_failure[k] })) : [];
  const abl = S ? Object.entries(S).map(([k, v]) => ({ s: SYSTEM_LABEL[k] ?? k, "Pass rate": v.pass_rate.mean, Recovery: v.recovery_rate.mean })) : [];

  const sel = (key: keyof typeof f, label: string, opts: [string, string][]) => (
    <select value={f[key]} aria-label={label} onChange={(e) => { setF({ ...f, [key]: e.target.value }); setPage(0); }} className={`${inputCls} h-7 text-[12px]`}>
      <option value="all">{label}: all</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );

  if (err) return <Notice tone="red" title="Cannot load the published results">{err}. Is the API running on port 8000?</Notice>;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[17px] font-semibold tracking-tight">Evidence explorer</h1>
        <p className="mt-0.5 max-w-[80ch] text-[12.5px] text-muted">Every published number traces back to a raw row, every row can be replayed in the arena, and real-model runs are listed apart from the published simulation.</p>
      </div>

      <div className="flex items-center gap-2 border-b border-line pb-1.5"><Pill tone="blue">Published</Pill><span className="text-[12.5px] font-semibold">Simulation results used in the paper</span><span className="text-[11.5px] text-muted">110 questions × 5 seeds × 4 systems</span></div>

      <Panel title="Reconciliation" aside={
        <Btn onClick={() => { setRecBusy(true); getReconcile(true).then(setRec).catch((e) => setErr(errMsg(e))).finally(() => setRecBusy(false)); }} disabled={recBusy || !rec}>
          {recBusy ? <><Spinner /> Re-running 2,200 runs…</> : "Recompute from scratch"}</Btn>} pad={false}>
        {!rec ? <div className="px-3.5"><Loading /></div> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-[12px]" data-testid="reconcile">
              <thead><tr className="text-left text-[11px] text-muted"><th className="px-3.5 py-2 font-medium">System</th><th className="px-3.5 text-right font-medium">Reported pass %</th><th className="px-3.5 font-medium">From {rec.n_rows} CSV rows</th><th className="px-3.5 font-medium">Re-running the code</th></tr></thead>
              <tbody>{rec.systems.map((s) => (
                <tr key={s.system} className="border-t border-line">
                  <td className="px-3.5 py-1.5 text-fg-2">{SYSTEM_LABEL[s.system] ?? s.system}</td>
                  <td className="px-3.5 text-right font-mono tabular">{s.summary.toFixed(2)}</td>
                  <td className="px-3.5"><span className="mr-2 font-mono tabular">{s.from_csv.toFixed(2)}</span><Mark ok={s.csv_matches} /></td>
                  <td className="px-3.5">{s.recomputed === undefined ? <span className="text-[11.5px] text-faint">not run</span> : <><span className="mr-2 font-mono tabular">{s.recomputed.toFixed(2)}</span><Mark ok={s.recompute_matches} /></>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Panel>

      {!S ? <Loading label="Loading charts…" /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Tokens per question by tier"><Bars data={cost} x="tier" series={[{ key: "Prompt chaining", color: SERIES.chaining }, { key: "Bounded-agentic", color: SERIES.agentic }]} /></Panel>
          <Panel title="Latency per question by tier" aside="simulated seconds"><Bars data={lat} x="tier" unit="s" series={[{ key: "Prompt chaining", color: SERIES.chaining }, { key: "Bounded-agentic", color: SERIES.agentic }]} /></Panel>
          <Panel title="Pass rate by injected difficulty"><Bars data={inj} x="d" yMax={100} unit="%" height={250} series={[{ key: "Prompt chaining", color: SERIES.chaining }, { key: "Bounded-agentic", color: SERIES.agentic }]} /></Panel>
          <Panel title="Ablations" aside="recovery = ambiguous + edge tiers"><Bars data={abl} x="s" yMax={100} unit="%" height={250} series={[{ key: "Pass rate", color: SERIES.agentic }, { key: "Recovery", color: SERIES.third }]} /></Panel>
        </div>
      )}

      <Panel title="Raw rows" aside={rows ? <span data-testid="row-count">{filtered.length} of {rows.length}</span> : undefined} pad={false}>
        <div className="flex flex-wrap gap-1.5 border-b border-line px-3.5 py-2.5">
          {sel("system", "System", ["chaining", "agentic", "agentic_no_router", "agentic_no_verifier"].map((s) => [s, SYSTEM_LABEL[s]]))}
          {sel("tier", "Tier", TIERS.map((t) => [t, TIER_SHORT[t]]))}
          {sel("inj", "Difficulty", Object.entries(INJ_LABEL))}
          {sel("passed", "Result", [["1", "Pass"], ["0", "Fail"]])}
          {sel("seed", "Seed", ["0", "1", "2", "3", "4"].map((s) => [s, `Seed ${s}`]))}
        </div>
        {!rows ? <div className="px-3.5"><Loading /></div> : filtered.length === 0 ? <p className="px-3.5 py-4 text-[12.5px] text-muted">No rows match these filters.</p> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[12px]" data-testid="rows">
                <thead><tr className="text-left text-[11px] text-muted">{["Question", "System", "Seed", "Tier", "Difficulty", "Result", "Tokens", "Latency (sim) s", "Calls", ""].map((h, i) => <th key={h || i} className={`px-3 py-2 font-medium ${i >= 6 && i <= 8 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {pageRows.map((r, i) => (
                    <tr key={`${r.system}${r.seed}${r.id}${i}`} className="border-t border-line hover:bg-surface-2">
                      <td className="px-3 py-1.5 font-mono">{r.id}</td><td className="px-3 text-fg-2">{SYSTEM_LABEL[r.system] ?? r.system}</td><td className="px-3 font-mono">{r.seed}</td>
                      <td className="px-3 text-fg-2">{TIER_SHORT[r.tier]}</td><td className="px-3 text-fg-2">{INJ_LABEL[r.injected_failure]}</td>
                      <td className={`px-3 font-medium ${r.passed === "1" ? "text-teal" : "text-red"}`}>{r.passed === "1" ? "Pass" : "Fail"}</td>
                      <td className="px-3 text-right font-mono tabular">{r.tokens}</td><td className="px-3 text-right font-mono tabular">{r.latency_s}</td><td className="px-3 text-right font-mono tabular">{r.llm_calls}</td>
                      <td className="px-3 text-right">{(r.system === "chaining" || r.system === "agentic") ? <Link className="text-blue hover:underline" href={`/?q=${r.id}&seed=${r.seed}&run=1`}>Replay</Link> : <span className="text-[11px] text-faint" title="The arena compares the two main systems">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center gap-2 border-t border-line px-3.5 py-2 text-[12px] text-muted">
              <Btn onClick={() => setPage(page - 1)} disabled={page === 0}>Previous</Btn>
              <span data-testid="page">Page {page + 1} of {pages}</span>
              <Btn onClick={() => setPage(page + 1)} disabled={page + 1 >= pages}>Next</Btn>
            </div>
          </>
        )}
      </Panel>

      <div className="flex items-center gap-2 border-b border-line pt-2 pb-1.5"><Pill tone="amber">Real model</Pill><span className="text-[12.5px] font-semibold">Ollama runs from the arena</span><span className="text-[11.5px] text-muted">results/real_model_runs.jsonl · not part of the published results</span></div>
      {real && real.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="real-stats">
          {realStats.map((x) => (
            <div key={x.s} className="rounded-lg border border-line bg-surface px-3.5 py-2.5">
              <div className="flex items-baseline justify-between gap-2"><span className="text-[12.5px] font-semibold">{SYSTEM_LABEL[x.s]}</span><span className="text-[11px] text-muted">prompt v{pv} · completed runs</span></div>
              {x.n === 0 ? <p className="mt-1 text-[12px] text-muted">No completed runs with the current prompts.</p> : (
                <div className="mt-1 grid grid-cols-3 gap-3 text-[12px]">
                  <div><div className="text-[11px] text-muted">Passed</div><div className="font-mono tabular">{x.pass} / {x.n}</div><div className="text-[10.5px] text-faint">{x.uniq} distinct question{x.uniq === 1 ? "" : "s"}</div></div>
                  <div><div className="text-[11px] text-muted">Mean tokens</div><div className="font-mono tabular">{x.tok.toFixed(0)}</div></div>
                  <div><div className="text-[11px] text-muted">Mean LLM time</div><div className="font-mono tabular">{x.llm.toFixed(1)} s</div><div className="text-[10.5px] text-faint">measured</div></div>
                </div>
              )}
            </div>
          ))}
          <p className="text-[11.5px] text-muted sm:col-span-2">Ad-hoc runs chosen in the arena, often repeated on the same question. A tally, not a benchmark score.</p>
        </div>
      )}
      <Panel pad={false} title={real && real.length ? `Runs (${realShown.length})` : undefined} aside={oldCount > 0 ? (
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={showOld} onChange={(e) => setShowOld(e.target.checked)} aria-label="Show runs with earlier prompts" />
          include {oldCount} run{oldCount === 1 ? "" : "s"} with earlier prompts</label>) : undefined}>
        {realErr ? <div className="p-3.5"><Notice tone="red">Cannot load real-model runs: {realErr}</Notice></div> : !real ? <div className="px-3.5"><Loading /></div> : real.length === 0 ? (
          <p className="px-3.5 py-4 text-[12.5px] text-muted">No real-model runs yet. Select &ldquo;Ollama&rdquo; as the backend in the arena and run an incident.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-[12px]" data-testid="real-runs">
              <thead><tr className="text-left text-[11px] text-muted">{["Time (UTC)", "Question", "System", "Model", "Prompts", "Status", "Result", "Root cause → action", "Tokens (in/out)", "Calls", "LLM s (measured)", "Wall s"].map((h, i) => <th key={h} className={`px-3 py-2 font-medium ${i >= 8 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
              <tbody>{realShown.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="px-3 py-1.5 font-mono text-[11px] text-muted">{r.timestamp.replace("T", " ").replace("+00:00", "")}</td>
                  <td className="px-3 font-mono">{r.id}</td><td className="px-3 text-fg-2">{SYSTEM_LABEL[r.system] ?? r.system}</td><td className="px-3 font-mono text-fg-2">{r.model}</td>
                  <td className="px-3">{ver(r) === pv ? <span className="font-mono text-[11.5px] text-fg-2">v{ver(r)}</span> : <span className="font-mono text-[11.5px] text-faint" title="Before fault signatures and runbook rules were added to real-model prompts">v{ver(r)} · earlier</span>}</td>
                  <td className="px-3">{r.status === "completed" ? <span className="text-fg-2">completed</span> : <span className={r.status === "failed" ? "text-red" : "text-amber"} title={r.error}>{r.status}</span>}</td>
                  <td className={`px-3 font-medium ${r.passed === undefined ? "text-faint" : r.passed ? "text-teal" : "text-red"}`}>{r.passed === undefined ? "—" : r.passed ? "Pass" : "Fail"}</td>
                  <td className="max-w-[260px] truncate px-3 font-mono text-[11.5px] text-fg-2" title={r.error}>{r.error ? r.error : `${r.outcome === "escalate" ? "escalate" : r.root_cause} → ${r.remediation}`}</td>
                  <td className="px-3 text-right font-mono tabular">{r.prompt_tokens}/{r.completion_tokens}</td><td className="px-3 text-right font-mono tabular">{r.calls}</td>
                  <td className="px-3 text-right font-mono tabular">{r.llm_latency.toFixed(1)}</td><td className="px-3 text-right font-mono tabular">{r.wall_s.toFixed(1)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
