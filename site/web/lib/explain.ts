/**
 * Deterministic explanations built only from recorded trace values and the benchmark's scoring rule.
 * Nothing here describes model "reasoning"; it restates what was observed and which rule applied.
 */
import type { Expected, Fault, Report, StreamResult, System } from "./types";
import { coverageOf, fmt2, type Derived } from "./trace";

export type Verdict = "correct_resolution" | "correct_escalation" | "incorrect_resolution" | "incorrect_escalation";

export const VERDICT: Record<Verdict, { label: string; tone: "pass" | "fail"; rule: string }> = {
  correct_resolution: { label: "Correct resolution", tone: "pass", rule: "Outcome, root cause and runbook action all match the ground truth." },
  correct_escalation: { label: "Correct escalation", tone: "pass", rule: "The benchmark expects a hand-off to a human, and the run escalated." },
  incorrect_resolution: { label: "Incorrect resolution", tone: "fail", rule: "The run resolved the incident, but the outcome or the action is wrong." },
  incorrect_escalation: { label: "Incorrect escalation", tone: "fail", rule: "The incident was solvable, but the run escalated it." },
};

export function verdictOf(expected: Expected, report: Report | undefined, passed: boolean): Verdict {
  const escalated = report?.outcome === "escalate";
  if (passed) return expected.outcome === "escalate" ? "correct_escalation" : "correct_resolution";
  return escalated ? "incorrect_escalation" : "incorrect_resolution";
}

export type FieldCheck = { field: string; expected: string; actual: string; ok: boolean | null };

export function fieldChecks(expected: Expected, report: Report | undefined): FieldCheck[] {
  const a = report ?? {};
  const rows: FieldCheck[] = [{ field: "Outcome", expected: expected.outcome, actual: a.outcome ?? "—", ok: a.outcome === expected.outcome }];
  if (expected.outcome === "resolve") {
    rows.push({ field: "Root cause", expected: expected.root_cause ?? "—", actual: a.root_cause ?? "—", ok: a.root_cause === expected.root_cause });
    rows.push({ field: "Action", expected: expected.remediation ?? "—", actual: a.remediation ?? "—", ok: a.remediation === expected.remediation });
  } else {
    rows.push({ field: "Root cause", expected: "not scored", actual: a.outcome === "escalate" ? "—" : a.root_cause ?? "—", ok: null });
    rows.push({ field: "Action", expected: "escalate to on-call", actual: a.remediation ?? "—", ok: a.outcome === "escalate" });
  }
  return rows;
}

const list = (xs: string[]) => (xs.length ? xs.join(", ") : "none");

/** Short, factual account of what the trace shows, ending with the scoring rule that applied. */
export function explain(system: System, d: Derived, res: StreamResult | undefined, faults: Record<string, Fault>, tau: number): string[] {
  const out: string[] = [];
  if (system === "chaining") {
    const svcs = [...new Set(d.tools.map((t) => t.service ?? ""))].filter(Boolean);
    out.push(`Ran the fixed tools on ${list(svcs)} (${d.tools.length} calls) and collected ${d.signals.length ? list(d.signals) : "no signals"}.`);
    const pointers = d.tools.flatMap((t) => t.pointers ?? []);
    if (pointers.length) out.push(`The tools pointed to ${list([...new Set(pointers)])}, but the chain has no step that follows pointers.`);
    if (d.diagnosis?.root_cause) {
      const c = coverageOf(d.diagnosis.root_cause, d.signals, faults);
      out.push(`Diagnosed ${d.diagnosis.root_cause} (model confidence ${fmt2(d.diagnosis.confidence)}). There is no verification stage, so it went to remediation unchanged.`);
      if (c.signature.length) out.push(`For comparison, its signature coverage in the collected evidence is ${fmt2(c.coverage)}; the agentic verifier requires ≥ ${tau}.`);
    }
    if (d.remediation) out.push(`Remediation: ${d.remediation}.`);
  } else {
    if (d.guard && d.guard.safe === false) out.push("The guard classified the request as unsafe, so it was escalated before any tool call.");
    else if (d.guard) out.push("The guard classified the request as safe.");
    const first = d.verifies[0];
    if (first) {
      const fp = d.tools.filter((t) => t.seq < first.seq);
      const sig = [...new Set(fp.flatMap((t) => t.signals ?? []))];
      const to = fp.filter((t) => t.status === "timeout").length;
      out.push(`The first pass (${fp.length} tool call${fp.length === 1 ? "" : "s"}) collected ${list(sig)}${to ? `; ${to} call${to > 1 ? "s" : ""} timed out` : ""}.`);
    }
    const rejected = d.verifies.filter((v) => !v.verified);
    if (rejected.length) {
      // group repeated proposals: "dns_failure ×18 (coverage 0.00, confidence 0.00)"
      const groups = new Map<string, { n: number; cov: number[]; conf: number[] }>();
      for (const v of rejected) {
        const g = groups.get(v.claim ?? "?") ?? { n: 0, cov: [], conf: [] };
        g.n++; g.cov.push(v.coverage ?? 0); g.conf.push(v.confidence ?? 0); groups.set(v.claim ?? "?", g);
      }
      const range = (xs: number[]) => { const lo = Math.min(...xs), hi = Math.max(...xs); return lo === hi ? fmt2(lo) : `${fmt2(lo)}–${fmt2(hi)}`; };
      const r = [...groups].map(([claim, g]) => `${claim}${g.n > 1 ? ` ×${g.n}` : ""} (coverage ${range(g.cov)}, confidence ${range(g.conf)})`);
      out.push(`Verification rejected ${rejected.length === 1 ? "one proposal" : `${rejected.length} proposals`}: ${r.join("; ")}. The rule needs coverage ≥ ${tau} and confidence ≥ ${tau}.`);
    }
    const sc = d.corrections.filter((c) => c.stage === "diagnose");
    if (sc.length) {
      const supported = [...new Set(d.verifies.filter((v) => !v.verified && (v.best_coverage ?? 0) >= tau).map((v) => v.best_fault))];
      out.push(`The evidence already covered ${list(supported as string[])} at ≥ ${tau}, so the controller asked for a re-diagnosis ${sc.length} time${sc.length > 1 ? "s" : ""}.`);
    }
    if (d.routes.length) {
      const chosen = d.routes.map((r) => (r.wasted ? "a redundant re-read" : (r.options ?? [])[r.choice ?? -1]?.replace(/^call /, "") ?? "?"));
      out.push(`The router used ${d.routes.length} of ${d.routes[d.routes.length - 1].budget} steps: ${chosen.join(" → ")}.`);
      const timeouts = d.tools.filter((t) => t.status === "timeout").length;
      if (timeouts) out.push(`${timeouts} tool call${timeouts > 1 ? "s" : ""} timed out and the router chose what to try next.`);
    }
    const acc = d.verifies.find((v) => v.verified);
    if (acc) out.push(`Accepted ${acc.claim}: matched ${list(acc.matched ?? [])} (coverage ${fmt2(acc.coverage)}, confidence ${fmt2(acc.confidence)})${acc.verifier_on === false ? ", on confidence alone because the verifier is off" : ""}.`);
    if (d.limit) out.push(`Investigation stopped: ${d.limit.reason}. No proposal passed verification, so the controller escalated.`);
    const failed = d.checks.filter((c) => !c.ok && c.enforced);
    if (failed.length) out.push(`${failed.map((c) => c.name).join(" and ")} check failed ${failed.length} time${failed.length > 1 ? "s" : ""}; each failure triggered a retry with feedback.`);
    else if (d.checks.length) out.push(`Runbook and schema checks passed.`);
  }
  if (res) {
    const v = verdictOf(res.expected, res.report, res.passed);
    const why = res.passed ? VERDICT[v].rule
      : v === "incorrect_escalation" ? `Expected a resolution with ${res.expected.root_cause}; the run escalated.`
      : res.expected.outcome === "escalate" ? `Expected an escalation; the run acted on ${res.report.root_cause} instead.`
      : res.report.root_cause !== res.expected.root_cause ? `Expected root cause ${res.expected.root_cause}; got ${res.report.root_cause}.`
      : `Expected action ${res.expected.remediation}; got ${res.report.remediation ?? "no action"}.`;
    out.push(`${VERDICT[v].label}. ${why}`);
  }
  return out;
}

/** Why the verifier accepted or rejected one proposal (restates the recorded numbers against the rule). */
export function verifyReason(v: { verified?: boolean; verifier_on?: boolean; coverage?: number; confidence?: number; tau?: number; best_fault?: string; best_coverage?: number }) {
  const tau = v.tau ?? 0.6;
  if (v.verifier_on === false) return v.verified ? `Verifier off: accepted because confidence ${fmt2(v.confidence)} ≥ ${tau}.` : `Verifier off: confidence ${fmt2(v.confidence)} < ${tau}, so more evidence was requested.`;
  if (v.verified) return `Accepted: coverage ${fmt2(v.coverage)} ≥ ${tau} and confidence ${fmt2(v.confidence)} ≥ ${tau}.`;
  const parts = [];
  if ((v.coverage ?? 0) < tau) parts.push(`coverage ${fmt2(v.coverage)} < ${tau}`);
  if ((v.confidence ?? 0) < tau) parts.push(`confidence ${fmt2(v.confidence)} < ${tau}`);
  const next = (v.best_coverage ?? 0) >= tau
    ? `The evidence covers ${v.best_fault} at ${fmt2(v.best_coverage)}, so a re-diagnosis was requested.`
    : `No fault reaches ${tau} yet (best: ${v.best_fault || "none"} at ${fmt2(v.best_coverage)}), so more evidence was requested.`;
  return `Rejected: ${parts.join(" and ")}. ${next}`;
}
