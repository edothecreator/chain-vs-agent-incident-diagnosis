"use client";
import Diagram from "./Diagram";
import { Details, Meter, Notice, Panel, Pill, Spinner, type Tone } from "./ui";
import { VERDICT, explain, fieldChecks, verdictOf, verifyReason } from "@/lib/explain";
import { callBound, coverageOf, derive, fmt2, retryStats } from "@/lib/trace";
import type { Pipe } from "@/lib/useRun";
import type { View } from "@/lib/view";
import type { Ev, Fault, System } from "@/lib/types";

export const NAME: Record<System, string> = { chaining: "Prompt chaining", agentic: "Bounded-agentic" };
const BLURB: Record<System, string> = {
  chaining: "Fixed sequence of LLM stages. No routing, no checks, always resolves.",
  agentic: "Chained skeleton + router, verifier, self-correction and escalation under bounds.",
};

export function ExecPill({ pipe }: { pipe: Pipe }) {
  switch (pipe.exec) {
    case "running": return <Pill tone="blue"><Spinner className="h-2.5 w-2.5" /> Running</Pill>;
    case "completed": return <Pill tone="neutral">Completed</Pill>;
    case "failed": return <Pill tone="red">Execution failed</Pill>;
    case "cancelled": return <Pill tone="amber">Cancelled</Pill>;
    default: return <Pill tone="muted">Idle</Pill>;
  }
}

export function VerdictPill({ pipe }: { pipe: Pipe }) {
  const r = pipe.result;
  if (!r) return <Pill tone="muted" title="Evaluation needs a completed run">Not evaluated</Pill>;
  const v = verdictOf(r.expected, r.report, r.passed);
  const tone: Tone = v === "correct_resolution" ? "teal" : v === "correct_escalation" ? "blue" : "red";
  return <Pill tone={tone} title={VERDICT[v].rule}>{r.passed ? "PASS" : "FAIL"} · {VERDICT[v].label}</Pill>;
}

/** Latency label that never mixes simulated and measured time without saying so. */
export function latencyText(pipe: Pipe) {
  const r = pipe.result;
  if (!r) return null;
  if (!r.latency_measured) return { main: `${r.usage.latency.toFixed(2)} s`, note: "simulated" };
  return { main: `${r.usage.llm_latency.toFixed(1)} s`, note: `measured LLM · +${r.usage.tool_latency.toFixed(1)} s simulated tools` };
}

// ---------------------------------------------------------------- sections

export function ColumnHead({ system, pipe, view, focused, onFocus }: { system: System; pipe: Pipe; view: View; focused: boolean; onFocus: () => void }) {
  const replaying = pipe.exec !== "running" && !view.complete && pipe.events.length > 0;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold tracking-tight text-fg">{NAME[system]}</h2>
          <ExecPill pipe={pipe} />
          {replaying && <Pill tone="muted">Replay {view.shown.length}/{pipe.events.length}</Pill>}
        </div>
        <p className="mt-0.5 text-[11.5px] text-muted">{BLURB[system]}</p>
      </div>
      <button onClick={onFocus} className="shrink-0 rounded-md border border-line-strong px-2 py-1 text-[11.5px] text-fg-2 hover:bg-surface-3"
        aria-label={focused ? "Back to the side-by-side comparison" : `Inspect ${NAME[system]} in detail`}>
        {focused ? "← Back to comparison" : "Inspect"}
      </button>
    </div>
  );
}

export function DiagramPanel({ system, view }: { system: System; view: View }) {
  return (
    <Panel pad={false} className="px-2 py-2">
      <Diagram system={system} nodeStatus={view.nodeStatus} visits={view.visits} edgeStatus={view.edgeStatus} animate={view.animate} errorNode={view.errorNode} />
    </Panel>
  );
}

export function Explanation({ system, pipe, view, faults, tau }: { system: System; pipe: Pipe; view: View; faults: Record<string, Fault>; tau: number }) {
  if (pipe.exec === "idle") return <Panel title="What happened"><p className="text-[12.5px] text-muted">Run the incident to see the trace.</p></Panel>;
  const d = derive(view.shown, system);
  const lines = explain(system, d, view.complete ? pipe.result : undefined, faults, tau);
  return (
    <Panel title="What happened" aside={!view.complete && pipe.exec !== "running" ? "partial · replay in progress" : "from the recorded trace"}>
      {pipe.exec === "failed" && <div className="mb-2"><Notice tone="red" title="The run did not finish">{pipe.error}</Notice></div>}
      {pipe.exec === "cancelled" && <div className="mb-2"><Notice tone="amber" title="Cancelled">{pipe.error}</Notice></div>}
      {lines.length === 0 ? <p className="text-[12.5px] text-muted">{pipe.exec === "running" ? "Waiting for the first step…" : "No steps recorded."}</p> : (
        <ol className="space-y-1.5 text-[12.5px] leading-relaxed text-fg-2">
          {lines.map((l, i) => (
            <li key={i} className={`flex gap-2 ${i === lines.length - 1 && view.complete && pipe.result ? "text-fg" : ""}`}>
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-faint" />{l}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

export function Scoring({ pipe, view }: { pipe: Pipe; view: View }) {
  const r = pipe.result;
  if (!r || !view.complete) {
    return (
      <Panel title="Evaluation">
        <p className="text-[12.5px] text-muted">
          {pipe.exec === "failed" || pipe.exec === "cancelled" ? "Not evaluated: the run did not complete." : pipe.exec === "idle" ? "Not evaluated yet." : r ? "Shown when the replay reaches the end of the trace." : "Evaluated when the run completes."}
        </p>
      </Panel>
    );
  }
  const v = verdictOf(r.expected, r.report, r.passed);
  return (
    <Panel title="Evaluation" aside={<VerdictPill pipe={pipe} />}>
      <table className="w-full text-[12px]">
        <thead><tr className="text-left text-[11px] text-muted"><th className="w-24 pb-1 font-medium" /><th className="pb-1 font-medium">Expected</th><th className="pb-1 font-medium">Actual</th><th className="w-6" /></tr></thead>
        <tbody>
          {fieldChecks(r.expected, r.report).map((f) => (
            <tr key={f.field} className="border-t border-line">
              <td className="py-1.5 text-muted">{f.field}</td>
              <td className="py-1.5 font-mono text-[11.5px] break-all text-fg-2">{f.expected}</td>
              <td className={`py-1.5 font-mono text-[11.5px] break-all ${f.ok === false ? "text-red" : "text-fg"}`}>{f.actual}</td>
              <td className="py-1.5 text-right">{f.ok === null ? <span className="text-faint">–</span> : f.ok ? <span className="text-teal">✓</span> : <span className="text-red">✗</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11.5px] text-muted">Rule: {VERDICT[v].rule}</p>
    </Panel>
  );
}

export function Budget({ system, pipe, view }: { system: System; pipe: Pipe; view: View }) {
  const d = derive(view.shown, system);
  const u = d.usage;
  const lat = latencyText(pipe);
  const costRow = (
    <div className="grid grid-cols-3 gap-3 border-t border-line pt-2.5 text-[12px]">
      <div><div className="text-[11px] text-muted">Tokens</div><div className="font-mono tabular">{u.tokens}</div></div>
      <div><div className="text-[11px] text-muted">Tool calls</div><div className="font-mono tabular">{u.tool_calls}</div></div>
      <div><div className="text-[11px] text-muted">Latency</div><div className="font-mono tabular">{view.complete && lat ? lat.main : `${u.latency.toFixed(2)} s`}</div>
        <div className="text-[10.5px] text-faint">{view.complete && lat ? lat.note : pipe.result?.latency_measured ? "measured, so far" : "simulated, so far"}</div></div>
    </div>
  );
  if (system === "chaining") {
    const services = d.tools.length ? new Set(d.tools.map((t) => t.service)).size : 0;
    return (
      <Panel title="Cost" aside="no bounds: the sequence is fixed">
        <div className="space-y-2 text-[12.5px]">
          <div className="flex items-baseline justify-between gap-3"><span className="text-fg-2">LLM calls</span>
            <span><span className="font-mono tabular text-fg">{u.calls}</span><span className="text-muted"> · fixed by input</span></span></div>
          <p className="text-[11.5px] text-muted">decompose + {services || "n"} service summar{services === 1 ? "y" : "ies"} + diagnose + remediate + format = {services ? 4 + services : "4 + n"}. The count depends on how many services the question names, not on the evidence.</p>
          {costRow}
        </div>
      </Panel>
    );
  }
  const cfg = pipe.result?.config;
  const B = cfg?.budget ?? 8, R = cfg?.retries ?? 2, guard = cfg?.guard ?? true;
  const bound = callBound(B, R, guard);
  const steps = d.routes.length ? d.routes[d.routes.length - 1].steps ?? 0 : 0;
  const rs = retryStats(view.shown);
  return (
    <Panel title="Bounded autonomy" aside={<span className="font-mono">B={B} · R={R} · τ={cfg?.tau ?? 0.6}{guard ? "" : " · guard off"}</span>}>
      <div className="space-y-3">
        <Meter label="Investigation steps" value={steps} max={B} tone={steps >= B ? "amber" : "teal"} hint="One step per router decision. At B the controller escalates." />
        <Meter label="LLM calls, observed vs theoretical maximum" value={u.calls} max={bound} tone="blue"
          hint={`Maximum ${guard ? "1 guard + " : ""}(B+1)(R+1) diagnoses + B routes + 2(R+1) remediate/format = ${bound}.`} />
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
          <div className="flex justify-between"><span className="text-fg-2">Diagnosis retries, current evidence</span><span className="font-mono tabular">{rs.diagnoseCurrent} / {R}</span></div>
          <div className="flex justify-between"><span className="text-fg-2">Remediation retries</span><span className="font-mono tabular">{rs.remediate} / {R}</span></div>
          <div className="flex justify-between"><span className="text-fg-2">Format retries</span><span className="font-mono tabular">{rs.format} / {R}</span></div>
          <div className="flex justify-between"><span className="text-fg-2">Total self-corrections</span><span className="font-mono tabular">{rs.total}</span></div>
        </div>
        {costRow}
      </div>
    </Panel>
  );
}

function SignalList({ signature, signals }: { signature: string[]; signals: string[] }) {
  return (
    <ul className="space-y-0.5">
      {signature.map((s) => {
        const hit = signals.includes(s);
        return <li key={s} className="flex items-center gap-2 font-mono text-[11.5px]">
          <span className={hit ? "text-teal" : "text-faint"}>{hit ? "●" : "○"}</span>
          <span className={hit ? "text-fg" : "text-muted"}>{s}</span>
          <span className="font-sans text-[10.5px] text-faint">{hit ? "observed" : "missing"}</span>
        </li>;
      })}
    </ul>
  );
}

export function Evidence({ system, view, faults, tau, open }: { system: System; view: View; faults: Record<string, Fault>; tau: number; open?: boolean }) {
  const d = derive(view.shown, system);
  const last = d.verifies[d.verifies.length - 1];
  const claim = system === "agentic" ? last?.claim : d.diagnosis?.root_cause;
  const conf = system === "agentic" ? last?.confidence : d.diagnosis?.confidence;
  const cov = coverageOf(claim, d.signals, faults);
  return (
    <Details open={open} summary="Evidence and verification" aside={`${d.signals.length} signals${system === "agentic" ? ` · ${d.verifies.length} proposal${d.verifies.length === 1 ? "" : "s"}` : ""}`}>
      <div className="space-y-3.5">
        <div>
          <div className="mb-1.5 text-[11px] font-medium text-muted">Collected signals</div>
          {d.signals.length ? <div className="flex flex-wrap gap-1">{d.signals.map((s) => (
            <span key={s} className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${cov.matched.includes(s) ? "border-teal/40 text-teal" : "border-line-strong text-fg-2"}`}>{s}</span>
          ))}</div> : <p className="text-[12px] text-muted">None yet.</p>}
        </div>
        {claim ? (
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <div className="mb-1 text-[11px] font-medium text-muted">Claimed root cause</div>
              <div className="mb-1.5 font-mono text-[12.5px] text-fg">{claim}</div>
              {cov.signature.length ? <SignalList signature={cov.signature} signals={d.signals} /> : <p className="text-[11.5px] text-muted">Not a fault in the catalogue, so it has no signature.</p>}
            </div>
            <div className="space-y-2.5">
              <Meter label="Signature coverage" value={Number(cov.coverage.toFixed(2))} max={1} marker={tau} tone={cov.coverage >= tau ? "teal" : "amber"} format={(x) => x.toFixed(2)} />
              <Meter label="Model confidence" value={Number((conf ?? 0).toFixed(2))} max={1} marker={tau} tone={(conf ?? 0) >= tau ? "teal" : "amber"} format={(x) => x.toFixed(2)} />
            </div>
          </div>
        ) : <p className="text-[12px] text-muted">No diagnosis yet{d.guard?.safe === false ? ": the guard escalated before diagnosis." : "."}</p>}
        {system === "agentic" && last && <Notice tone={last.verified ? "teal" : "amber"}>{verifyReason(last)}</Notice>}
        {system === "chaining" && claim && <Notice tone="neutral">The chain has no verifier. Coverage is computed here with the verifier&apos;s rule for comparison only; it did not affect the run.</Notice>}
        {system === "agentic" && d.verifies.length > 1 && (
          <div>
            <div className="mb-1 text-[11px] font-medium text-muted">Proposal history</div>
            <table className="w-full text-[11.5px]">
              <thead><tr className="text-left text-muted"><th className="font-medium">#</th><th className="font-medium">Claim</th><th className="text-right font-medium">Coverage</th><th className="text-right font-medium">Confidence</th><th className="text-right font-medium">Decision</th></tr></thead>
              <tbody className="font-mono">{d.verifies.map((v, i) => (
                <tr key={i} className="border-t border-line"><td className="py-1 text-muted">{i + 1}</td><td>{v.claim}</td>
                  <td className="text-right tabular">{fmt2(v.coverage)}</td><td className="text-right tabular">{fmt2(v.confidence)}</td>
                  <td className={`text-right font-sans ${v.verified ? "text-teal" : "text-amber"}`}>{v.verified ? "accepted" : "rejected"}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </Details>
  );
}

// ---------------------------------------------------------------- timeline

const KIND: Record<string, { tag: string; tone: Tone }> = {
  llm: { tag: "LLM", tone: "blue" }, tool: { tag: "Tool", tone: "neutral" }, verify: { tag: "Verify", tone: "amber" },
  route: { tag: "Route", tone: "blue" }, selfcorrect: { tag: "Retry", tone: "amber" }, check: { tag: "Check", tone: "amber" },
  guard: { tag: "Guard", tone: "neutral" }, limit: { tag: "Limit", tone: "amber" }, final: { tag: "Report", tone: "teal" },
};

function describe(e: Ev): { text: string; bad?: boolean } {
  const o = e.output ?? {};
  switch (e.kind) {
    case "llm": {
      const r = e.role;
      const s = r === "diagnose" ? `${o.root_cause ?? "?"}, confidence ${fmt2(o.confidence as number)}`
        : r === "remediate" ? String(o.remediation ?? "?") : r === "triage" ? (o.safe === false ? "unsafe" : "safe")
        : r === "route" ? `option #${String(o.choice ?? "?")}` : r === "decompose" ? `services: ${((o.services as string[]) ?? []).join(", ") || "none"}`
        : r === "summarize" ? `${((o.signals as string[]) ?? []).length} signals` : r === "format" ? `report (${Object.keys(o).join(", ") || "empty"})` : "";
      return { text: `${r} → ${s}`, bad: e.parsed === false };
    }
    case "tool": return { text: `${e.tool}(${e.service}) → ${e.status === "timeout" ? "timeout" : (e.signals ?? []).join(", ") || "no signals"}${e.pointers?.length ? ` · points to ${e.pointers.join(", ")}` : ""}`, bad: e.status === "timeout" };
    case "verify": return { text: `${e.claim}: coverage ${fmt2(e.coverage)}, confidence ${fmt2(e.confidence)} → ${e.verified ? "accepted" : "rejected"}` };
    case "route": return { text: e.wasted ? `wasted step (option ${e.choice} is not a tool call)` : (e.options ?? [])[e.choice ?? -1] ?? "?" };
    case "selfcorrect": return { text: `${e.stage}: ${e.reason}` };
    case "check": return { text: `${e.name} ${e.ok ? "passed" : "failed"}${e.enforced ? "" : " (not enforced)"}`, bad: !e.ok && e.enforced };
    case "guard": return { text: e.safe ? "request is safe" : "request violates the safety policy", bad: !e.safe };
    case "limit": return { text: String(e.reason) };
    case "final": return { text: `${e.report?.outcome}${e.report?.root_cause ? ` · ${e.report.root_cause}` : ""}${e.report?.remediation ? ` → ${e.report.remediation}` : ""}` };
    default: return { text: e.kind };
  }
}

export function Timeline({ pipe, view, open }: { pipe: Pipe; view: View; open?: boolean }) {
  const rows = view.shown.filter((e) => e.kind !== "node");
  const measured = pipe.result?.latency_measured ?? pipe.events.some((e) => e.measured);
  return (
    <Details open={open} summary="Event timeline" aside={`${rows.length} events`}>
      {rows.length === 0 ? <p className="text-[12px] text-muted">{pipe.exec === "running" ? "Waiting for events…" : "No events."}</p> : (
        <ol className={`space-y-px ${open ? "" : "max-h-80 overflow-y-auto pr-1"}`}>
          {rows.map((e) => {
            const k = KIND[e.kind] ?? { tag: e.kind, tone: "neutral" as Tone };
            const t = describe(e);
            return (
              <li key={e.seq} className="grid grid-cols-[2.25rem_3.6rem_1fr_auto] items-start gap-2 rounded px-1 py-1 text-[12px] hover:bg-surface-2">
                <span className="pt-0.5 font-mono text-[10.5px] text-faint tabular">{e.seq}</span>
                <Pill tone={k.tone}>{k.tag}</Pill>
                <span className={`min-w-0 font-mono text-[11.5px] break-words ${t.bad ? "text-red" : "text-fg-2"}`}>
                  {t.text}
                  {e.kind === "llm" && (e.raw !== undefined || e.prompt) && (
                    <details className="mt-0.5">
                      <summary className="font-sans text-[10.5px] text-faint hover:text-muted">raw {e.raw !== undefined ? "model output" : "prompt"}</summary>
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-line bg-bg p-2 text-[10.5px] text-muted">{e.raw !== undefined ? e.raw : e.prompt}</pre>
                    </details>
                  )}
                </span>
                {e.kind === "llm" ? <span className="pt-0.5 font-mono text-[10.5px] whitespace-nowrap text-faint tabular">{(e.prompt_tokens ?? 0) + (e.completion_tokens ?? 0)} tok · {e.latency?.toFixed(2)} s{measured ? "" : " sim"}</span> : <span />}
              </li>
            );
          })}
        </ol>
      )}
    </Details>
  );
}
