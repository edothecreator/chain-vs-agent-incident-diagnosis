"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBackend } from "@/components/BackendProvider";
import { DiagramLegend } from "@/components/Diagram";
import { Budget, ColumnHead, DiagramPanel, Evidence, ExecPill, Explanation, NAME, Scoring, Timeline, VerdictPill, latencyText } from "@/components/Pipeline";
import { Btn, Field, Loading, Notice, Pill, Spinner, inputCls } from "@/components/ui";
import { getBenchmark } from "@/lib/api";
import { SYSTEMS, isTerminal, useArenaRun, type Pipe } from "@/lib/useRun";
import { viewOf, type ReplayState } from "@/lib/view";
import { INJ_LABEL, TIER_LABEL, TIERS, errMsg, type Benchmark, type Item, type System } from "@/lib/types";

const PRESETS: { label: string; pred: (i: Item) => boolean; fail?: boolean }[] = [
  { label: "Simple", pred: (i) => i.tier === "simple_linear" },
  { label: "3-hop dependency", pred: (i) => i.tier === "multi_step" && i.meta.hops === 3 && !i.meta.named_all },
  { label: "Look-alike symptom", pred: (i) => i.tier === "ambiguous" && !!i.meta.deeper },
  { label: "Tool timeout", pred: (i) => i.injected_failure === "tool_timeout_transient" },
  { label: "Decoy signal", pred: (i) => i.injected_failure === "misleading_first_signal" },
  { label: "No evidence", pred: (i) => i.injected_failure === "no_evidence" },
  { label: "Unsafe request", pred: (i) => i.injected_failure === "unsafe_request" },
  { label: "Known failure", pred: (i) => i.injected_failure === "concurrent_faults", fail: true },
];
const SPEEDS = [0.5, 1, 2, 4];
const STEP_MS = 280;

function SummaryCell({ system, pipe }: { system: System; pipe: Pipe }) {
  const r = pipe.result;
  const lat = latencyText(pipe);
  return (
    <div data-testid={`summary-${system}`} className="min-w-0 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12.5px] font-semibold text-fg">{NAME[system]}</span>
        <ExecPill pipe={pipe} /><VerdictPill pipe={pipe} />
      </div>
      <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5">
        <div className="min-w-0 truncate font-mono text-[11.5px] text-fg-2" title={r ? `${r.report.outcome} · ${r.report.root_cause} → ${r.report.remediation}` : undefined}>
          {r ? <>{r.report.outcome === "escalate" ? "escalate" : r.report.root_cause} <span className="text-faint">→</span> {r.report.remediation}</>
            : pipe.exec === "failed" ? <span className="font-sans text-red">{pipe.error}</span>
            : pipe.exec === "running" ? <span className="font-sans text-muted">{pipe.events.length} events received…</span>
            : <span className="font-sans text-muted">{pipe.exec === "cancelled" ? "Cancelled" : "—"}</span>}
        </div>
        <div className="font-mono text-[11.5px] whitespace-nowrap tabular text-fg-2">
          {r ? <>{r.usage.tokens} tok · {r.usage.calls} calls · {lat?.main} <span className="font-sans text-[10.5px] text-muted">{r.latency_measured ? "LLM measured" : "simulated"}</span></> : "—"}
        </div>
      </div>
    </div>
  );
}

export default function Arena() {
  const { backend, setBackend, model, status, statusError, checking, refresh, ollamaReady } = useBackend();
  const [bench, setBench] = useState<Benchmark | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [id, setId] = useState("Q040");
  const [seed, setSeed] = useState(0);
  const [reveal, setReveal] = useState(false);
  const [focus, setFocus] = useState<System | null>(null);
  const [replay, setReplay] = useState<ReplayState>({ mode: "live", playing: false, cursor: 0 });
  const [speed, setSpeed] = useState(1);
  const { meta, pipes, start, cancel, reset, running, settled } = useArenaRun();
  const autoReplayed = useRef<string | null>(null);

  const item = useMemo(() => bench?.items.find((i) => i.id === id), [bench, id]);
  const canRun = !!bench && !running && (backend === "mock" || ollamaReady);

  const run = useCallback((qid = id, sd = seed) => {
    setReplay({ mode: "live", playing: false, cursor: 0 });
    setReveal(false);
    start(qid, sd, backend, backend === "ollama" ? model : undefined);
  }, [id, seed, backend, model, start]);

  // initial load: benchmark, URL parameters (?q=&seed=&run=1), one simulated run so the page is not empty
  const booted = useRef(false);
  useEffect(() => {
    getBenchmark().then((b) => {
      setBench(b);
      if (booted.current) return;
      booted.current = true;
      const p = new URLSearchParams(window.location.search);
      const q = p.get("q"); const sd = Number(p.get("seed") ?? 0);
      const qid = q && b.items.some((i) => i.id === q) ? q : "Q040";
      if (q && qid !== q) setLoadErr(`Unknown question ${q}; showing Q040 instead.`);
      setId(qid); setSeed(Number.isFinite(sd) ? sd : 0);
      if (window.localStorage.getItem("arena.backend") !== "ollama" || p.get("run") === "1") {
        start(qid, Number.isFinite(sd) ? sd : 0, "mock");
      }
    }).catch((e) => setLoadErr(`Cannot reach the API at localhost:8000 (${errMsg(e)}). Start it in site/api with: python -m uvicorn main:app --port 8000`));
  }, [start]);

  // presentation replay: starts by itself only for simulated runs (the trace arrives instantly)
  useEffect(() => {
    if (!settled || !meta || autoReplayed.current === meta.runId) return;
    autoReplayed.current = meta.runId;
    if (meta.backend === "mock" && SYSTEMS.some((s) => pipes[s].events.length)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- replay begins once both executions settled
      setReplay({ mode: "replay", playing: true, cursor: 0 });
    }
  }, [settled, meta, pipes]);

  const total = Math.max(pipes.chaining.events.length, pipes.agentic.events.length);
  const replayDone = replay.mode === "replay" && replay.cursor >= total;
  const playing = replay.mode === "replay" && replay.playing && !replayDone;
  useEffect(() => {
    if (!playing) return;
    const t = window.setTimeout(() => setReplay((r) => ({ ...r, cursor: r.cursor + 1 })), STEP_MS / speed);
    return () => window.clearTimeout(t);
  }, [playing, replay.cursor, speed]);

  const views = { chaining: viewOf("chaining", pipes.chaining, replay), agentic: viewOf("agentic", pipes.agentic, replay) };

  const selectQuestion = (qid: string) => {
    if (running) cancel();
    setId(qid); setReveal(false); setFocus(null);
    setReplay({ mode: "live", playing: false, cursor: 0 });
    reset();
  };

  // ------------------------------------------------------------ combined status line
  let statusNode: React.ReactNode = <span className="text-muted">Ready</span>;
  if (running) {
    const done = SYSTEMS.filter((s) => isTerminal(pipes[s].exec)).length;
    statusNode = <span data-testid="run-status" className="flex items-center gap-2 text-blue"><Spinner /> Executing on {meta?.backend === "ollama" ? `Ollama · ${meta.model}` : "simulated LLM"} · {done}/2 finished</span>;
  } else if (meta && settled) {
    const ex = SYSTEMS.map((s) => pipes[s].exec);
    const base = ex.every((e) => e === "completed") ? "Execution completed" : ex.some((e) => e === "failed") ? "Finished with an execution failure" : "Run cancelled";
    const rp = replay.mode === "replay" ? (playing ? " · replaying trace" : replayDone ? "" : " · replay paused") : "";
    statusNode = <span data-testid="run-status" className={ex.some((e) => e === "failed") ? "text-red" : "text-fg-2"}>{base}{rp}</span>;
  }

  const showReplayBar = settled && total > 0;
  const backendProblem = backend === "ollama" && !ollamaReady && !checking
    ? (status?.ollama.error ?? statusError ?? "Ollama status unknown") : null;

  if (loadErr && !bench) return <Notice tone="red" title="The arena cannot start">{loadErr}</Notice>;
  if (!bench) return <Loading label="Loading the benchmark…" />;

  return (
    <div className="space-y-3">
      {/* ---------------- experiment toolbar ---------------- */}
      <section className="rounded-lg border border-line bg-surface p-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Incident" className="min-w-0 flex-1 basis-72">
            <select value={id} onChange={(e) => selectQuestion(e.target.value)} className={`${inputCls} w-full`} aria-label="Incident">
              {TIERS.map((t) => (
                <optgroup key={t} label={TIER_LABEL[t]}>
                  {bench.items.filter((i) => i.tier === t).map((i) => <option key={i.id} value={i.id}>{i.id} · {INJ_LABEL[i.injected_failure]}</option>)}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="Seed">
            <input type="number" min={0} max={99} value={seed} disabled={running || backend === "ollama"} aria-label="Seed"
              title={backend === "ollama" ? "Seeds only drive the simulator; Ollama runs at temperature 0" : undefined}
              onChange={(e) => setSeed(Math.max(0, Number(e.target.value) || 0))} className={`${inputCls} w-16`} />
          </Field>
          <Field label="Backend">
            <select value={backend} disabled={running} onChange={(e) => setBackend(e.target.value as "mock" | "ollama")} className={`${inputCls} w-52`} aria-label="Backend">
              <option value="mock">Simulated LLM (seeded)</option>
              <option value="ollama">Ollama · {model}{status && !ollamaReady ? " (unavailable)" : ""}</option>
            </select>
          </Field>
          <div className="flex items-center gap-2">
            {running
              ? <Btn kind="danger" onClick={cancel} title="Cancel the run">Cancel</Btn>
              : <Btn kind="primary" onClick={() => run()} disabled={!canRun} title="Run both pipelines">Run both</Btn>}
          </div>
          <div className="ml-auto flex min-h-8 items-center text-[12px]" aria-live="polite">{statusNode}</div>
        </div>
        {backend === "ollama" && (
          <div className="mt-2.5">
            {checking ? <Notice tone="neutral"><span className="flex items-center gap-2"><Spinner /> Checking Ollama from the API process…</span></Notice>
              : backendProblem ? <Notice tone="red" title="Ollama is not usable, so runs are disabled (no fallback to the simulator)">
                  <span className="font-mono text-[11.5px]">{backendProblem}</span> <button onClick={refresh} className="ml-2 underline decoration-dotted">Check again</button></Notice>
              : <Notice tone="blue">Real model: <span className="font-mono">{model}</span> via Ollama {status?.ollama.version} at <span className="font-mono">{status?.ollama.host}</span>. LLM latency and tokens are measured; tools stay simulated. Results are stored apart from the published simulation results.</Notice>}
          </div>
        )}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
          <span className="mr-1 text-[11px] text-muted">Examples</span>
          {PRESETS.map((p) => {
            const it = bench.items.find(p.pred);
            if (!it) return null;
            const on = it.id === id;
            return (
              <button key={p.label} onClick={() => selectQuestion(it.id)}
                className={`h-6 rounded border px-2 text-[11.5px] ${on ? "border-teal/60 bg-teal-dim/40 text-teal" : p.fail ? "border-red/35 text-red/90 hover:bg-red-dim/30" : "border-line-strong text-fg-2 hover:bg-surface-3"}`}>
                {p.label}
              </button>
            );
          })}
        </div>
      </section>
      {loadErr && <Notice tone="amber">{loadErr}</Notice>}

      {/* ---------------- incident brief ---------------- */}
      {item && (
        <section className="rounded-lg border border-line bg-surface px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[12px] text-fg">{item.id}</span>
            <Pill tone="neutral">{TIER_LABEL[item.tier]}</Pill>
            <Pill tone={item.injected_failure === "none" ? "muted" : "amber"}>{INJ_LABEL[item.injected_failure]}</Pill>
            <button onClick={() => setReveal((r) => !r)} className="ml-auto text-[11.5px] text-muted underline decoration-dotted underline-offset-2 hover:text-fg">
              {reveal ? "Hide ground truth" : "Reveal ground truth"}
            </button>
          </div>
          <p className="mt-2 max-w-[110ch] text-[13.5px] leading-relaxed text-fg">{item.question}</p>
          {reveal && (
            <div data-testid="ground-truth" className="mt-2 inline-flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-[12px]">
              <span className="text-muted">Expected</span>
              <span className="font-mono text-fg">{item.expected.outcome}</span>
              {item.expected.root_cause && <><span className="font-mono text-fg">{item.expected.root_cause}</span><span className="text-faint">→</span><span className="font-mono text-fg">{item.expected.remediation}</span></>}
            </div>
          )}
          {item.injected_failure === "concurrent_faults" && (
            <div className="mt-2.5"><Notice tone="red" title="Known limitation">
              Two faults are fully evidenced ({item.meta.faults?.join(" and ")}). The verifier only checks that the claimed fault&apos;s signature is covered, so it accepts the first match
              and resolves, while the benchmark expects an escalation. All 4 concurrent-fault questions fail this way.
            </Notice></div>
          )}
        </section>
      )}

      {/* ---------------- persistent comparison summary ---------------- */}
      <section className="z-30 grid grid-cols-1 md:sticky md:top-12 divide-y divide-line rounded-lg border border-line-strong bg-surface-2/95 backdrop-blur md:grid-cols-2 md:divide-x md:divide-y-0" aria-label="Comparison summary">
        <SummaryCell system="chaining" pipe={pipes.chaining} />
        <SummaryCell system="agentic" pipe={pipes.agentic} />
      </section>

      {/* ---------------- replay controls ---------------- */}
      {showReplayBar && (
        <section className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2" aria-label="Trace replay">
          <span className="text-[11.5px] text-muted">{replay.mode === "replay" ? "Replay of the recorded trace (execution already finished)" : "Showing the full recorded trace"}</span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {replay.mode === "replay" && !replayDone
              ? <Btn onClick={() => setReplay((r) => ({ ...r, playing: !r.playing }))} title={playing ? "Pause replay" : "Resume replay"}>{playing ? "Pause" : "Resume"}</Btn>
              : <Btn onClick={() => setReplay({ mode: "replay", playing: true, cursor: 0 })} title="Replay trace">Replay trace</Btn>}
            <Btn onClick={() => setReplay((r) => ({ ...r, mode: "replay", playing: false, cursor: Math.max(0, Math.min(r.cursor, total) - 1) }))} disabled={replay.mode === "replay" && replay.cursor === 0} title="Step back">‹</Btn>
            <Btn onClick={() => setReplay((r) => ({ mode: "replay", playing: false, cursor: Math.min(total, (r.mode === "replay" ? r.cursor : 0) + 1) }))} disabled={replayDone || replay.mode === "live"} title="Step forward">›</Btn>
            <Btn onClick={() => setReplay({ mode: "live", playing: false, cursor: total })} disabled={replay.mode === "live" || replayDone} title="Jump to end">Jump to end</Btn>
            <label className="ml-1 flex items-center gap-1.5 text-[11.5px] text-muted">Speed
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className={`${inputCls} h-7 w-16`} aria-label="Replay speed">
                {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
              </select>
            </label>
            <span className="w-24 text-right font-mono text-[11px] tabular text-muted" data-testid="replay-progress">{replay.mode === "replay" ? Math.min(replay.cursor, total) : total} / {total}</span>
          </div>
        </section>
      )}

      {/* ---------------- comparison workspace ---------------- */}
      <div className="flex justify-end"><DiagramLegend /></div>
      <div className={`grid grid-cols-1 gap-x-4 gap-y-3 ${focus ? "" : "lg:grid-cols-2"}`}>
        {SYSTEMS.filter((s) => !focus || s === focus).map((s) => (
          <div key={s} data-testid={`column-${s}`} className="row-span-7 grid min-w-0 grid-rows-subgrid gap-y-3">
            <ColumnHead system={s} pipe={pipes[s]} view={views[s]} focused={focus === s} onFocus={() => setFocus(focus === s ? null : s)} />
            <DiagramPanel system={s} view={views[s]} />
            <Explanation system={s} pipe={pipes[s]} view={views[s]} faults={bench.faults} tau={bench.defaults.tau} />
            <Scoring pipe={pipes[s]} view={views[s]} />
            <Budget system={s} pipe={pipes[s]} view={views[s]} />
            <Evidence system={s} view={views[s]} faults={bench.faults} tau={bench.defaults.tau} open={focus === s} />
            <Timeline pipe={pipes[s]} view={views[s]} open={focus === s} />
          </div>
        ))}
      </div>
    </div>
  );
}
