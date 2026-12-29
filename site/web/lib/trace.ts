import type { Ev, Fault, System, Usage } from "./types";

export type NodeStatus = "pending" | "done" | "active" | "skipped" | "error";

/** Ordered node path of a run, with tool events attributed to the stage that issued them. */
export function nodeSequence(events: Ev[], system: System): string[] {
  const seq: string[] = [];
  let owner = "";
  for (const e of events) {
    if (e.kind !== "node" || !e.node) continue;
    let n = e.node;
    if (system === "chaining" && n === "tools") n = "exec";
    if (system === "agentic" && n === "tools" && owner === "first_pass") n = "first_pass";
    if (n !== "tools") owner = n;
    if (seq[seq.length - 1] !== n) seq.push(n);
  }
  return seq;
}

/** Maps a node-to-node transition onto the edge drawn for it (escalation shares one "limit" edge). */
export function edgeKey(a: string, b: string): string {
  if (b === "escalate") return a === "guard" ? "guard>escalate" : "router>escalate";
  return `${a}>${b}`;
}

export type Derived = {
  seq: string[];
  signals: string[];
  tools: Ev[];
  llm: Ev[];
  verifies: Ev[];
  routes: Ev[];
  corrections: Ev[];
  checks: Ev[];
  guard?: Ev;
  limit?: Ev;
  diagnosis?: { root_cause?: string; confidence?: number };
  remediation?: string;
  final?: Ev;
  usage: Usage;
};

export function derive(events: Ev[], system: System): Derived {
  const d: Derived = {
    seq: nodeSequence(events, system), signals: [], tools: [], llm: [], verifies: [], routes: [], corrections: [], checks: [],
    usage: { calls: 0, tokens: 0, latency: 0, tool_calls: 0 },
  };
  for (const e of events) {
    d.usage = e.usage;
    switch (e.kind) {
      case "tool": d.tools.push(e); for (const s of e.signals ?? []) if (!d.signals.includes(s)) d.signals.push(s); break;
      case "llm":
        d.llm.push(e);
        if (e.role === "diagnose") d.diagnosis = e.output as Derived["diagnosis"];
        if (e.role === "remediate") d.remediation = (e.output?.remediation as string) ?? "";
        break;
      case "verify": d.verifies.push(e); break;
      case "route": d.routes.push(e); break;
      case "selfcorrect": d.corrections.push(e); break;
      case "check": d.checks.push(e); break;
      case "guard": d.guard = e; break;
      case "limit": d.limit = e; break;
      case "final": d.final = e; break;
    }
  }
  return d;
}

/** Signature coverage computed the same way as the verifier (used to annotate the chain, which has no verifier). */
export function coverageOf(fault: string | undefined, signals: string[], faults: Record<string, Fault>) {
  const sig = fault ? faults[fault]?.signals ?? [] : [];
  const matched = sig.filter((s) => signals.includes(s));
  return { signature: sig, matched, missing: sig.filter((s) => !signals.includes(s)), coverage: sig.length ? matched.length / sig.length : 0 };
}

/** Self-corrections per stage. Diagnosis retries reset whenever new evidence is gathered (a router step). */
export function retryStats(events: Ev[]) {
  let current = 0, maxDiag = 0, remediate = 0, format = 0;
  let total = 0;
  for (const e of events) {
    if (e.kind === "route") current = 0;
    if (e.kind !== "selfcorrect") continue;
    total++;
    if (e.stage === "diagnose") { current++; maxDiag = Math.max(maxDiag, current); }
    if (e.stage === "remediate") remediate++;
    if (e.stage === "format") format++;
  }
  return { diagnoseCurrent: current, diagnoseMax: maxDiag, remediate, format, total };
}

/** Theoretical LLM-call bound of the bounded-agentic workflow for a configuration. */
export function callBound(budget: number, retries: number, guard: boolean) {
  return (guard ? 1 : 0) + (budget + 1) * (retries + 1) + budget + 2 * (retries + 1);
}

export const fmt2 = (x: number | undefined) => (x === undefined ? "—" : Number.isInteger(x) ? x.toFixed(2) : x.toFixed(2));
