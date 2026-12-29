/**
 * Execution diagram drawn in SVG. Semantic type (left stripe + caption) is independent of execution
 * status (fill/border). Motion appears only on the active node/edge, and only while `animate` is true.
 */
import type { NodeStatus } from "@/lib/trace";
import { edgeKey } from "@/lib/trace";

type Kind = "llm" | "tool" | "check" | "end";
type NodeDef = { id: string; label: string; kind: Kind; caption: string; col: number; row: number };
type EdgeDef = { from: string; to: string; route: "R" | "L" | "D" | "U" | "arc" | "under"; label?: string };

const W = 118, NW = 104, NH = 40, RH = 66, PX = 8;
const KIND_COLOR: Record<Kind, string> = { llm: "var(--color-blue)", tool: "var(--color-fg-2)", check: "var(--color-amber)", end: "var(--color-muted)" };

const CHAIN: { nodes: NodeDef[]; edges: EdgeDef[]; rows: number; top: number; note: string } = {
  top: 54, rows: 2, note: "No feedback path: every stage trusts the previous stage's output.",
  nodes: [
    { id: "decompose", label: "Decompose", kind: "llm", caption: "LLM", col: 0, row: 0 },
    { id: "exec", label: "Fixed tools", kind: "tool", caption: "TOOLS + LLM", col: 1, row: 0 },
    { id: "diagnose", label: "Diagnose", kind: "llm", caption: "LLM", col: 2, row: 0 },
    { id: "remediate", label: "Remediate", kind: "llm", caption: "LLM", col: 3, row: 0 },
    { id: "format", label: "Format", kind: "llm", caption: "LLM", col: 4, row: 0 },
    { id: "report", label: "Report", kind: "end", caption: "ALWAYS RESOLVES", col: 4, row: 1 },
  ],
  edges: [
    { from: "decompose", to: "exec", route: "R" }, { from: "exec", to: "diagnose", route: "R" },
    { from: "diagnose", to: "remediate", route: "R" }, { from: "remediate", to: "format", route: "R" },
    { from: "format", to: "report", route: "D" },
  ],
};

const AGENT: typeof CHAIN = {
  top: 24, rows: 3, note: "",
  nodes: [
    { id: "guard", label: "Guard", kind: "llm", caption: "POLICY · LLM", col: 0, row: 0 },
    { id: "first_pass", label: "First pass", kind: "tool", caption: "DEFAULT TOOLS", col: 1, row: 0 },
    { id: "diagnose", label: "Diagnose", kind: "llm", caption: "LLM", col: 2, row: 0 },
    { id: "verify", label: "Verify", kind: "check", caption: "COVERAGE ≥ τ", col: 3, row: 0 },
    { id: "remediate", label: "Remediate", kind: "llm", caption: "LLM", col: 4, row: 0 },
    { id: "escalate", label: "Escalate", kind: "end", caption: "TO ON-CALL", col: 0, row: 1 },
    { id: "tools", label: "Tools", kind: "tool", caption: "LOGS · METRICS · …", col: 2, row: 1 },
    { id: "router", label: "Router", kind: "llm", caption: "NEXT TOOL · LLM", col: 3, row: 1 },
    { id: "runbook", label: "Runbook check", kind: "check", caption: "CONTROLLER", col: 4, row: 1 },
    { id: "report", label: "Report", kind: "end", caption: "RESOLVE", col: 2, row: 2 },
    { id: "schema", label: "Schema check", kind: "check", caption: "CONTROLLER", col: 3, row: 2 },
    { id: "format", label: "Format", kind: "llm", caption: "LLM", col: 4, row: 2 },
  ],
  edges: [
    { from: "guard", to: "first_pass", route: "R" }, { from: "first_pass", to: "diagnose", route: "R" },
    { from: "diagnose", to: "verify", route: "R" }, { from: "verify", to: "remediate", route: "R" },
    { from: "verify", to: "diagnose", route: "arc", label: "re-diagnose ≤ R" },
    { from: "verify", to: "router", route: "D", label: "reject" }, { from: "router", to: "tools", route: "L" },
    { from: "tools", to: "diagnose", route: "U", label: "evidence" },
    { from: "remediate", to: "runbook", route: "D" }, { from: "runbook", to: "format", route: "D" },
    { from: "format", to: "schema", route: "L" }, { from: "schema", to: "report", route: "L" },
    { from: "guard", to: "escalate", route: "D", label: "unsafe" },
    { from: "router", to: "escalate", route: "under", label: "limit reached" },
  ],
};

export type EdgeState = "idle" | "done" | "active" | "skipped";

function box(n: NodeDef, top: number) { return { x: PX + n.col * W, y: top + n.row * RH }; }

function pathFor(e: EdgeDef, a: { x: number; y: number }, b: { x: number; y: number }) {
  const acx = a.x + NW / 2, bcx = b.x + NW / 2, acy = a.y + NH / 2, bcy = b.y + NH / 2;
  switch (e.route) {
    case "R": return { d: `M${a.x + NW},${acy} L${b.x - 3},${bcy}`, lx: (a.x + NW + b.x) / 2, ly: acy - 6 };
    case "L": return { d: `M${a.x},${acy} L${b.x + NW + 3},${bcy}`, lx: (a.x + b.x + NW) / 2, ly: acy - 6 };
    case "D": return { d: `M${acx},${a.y + NH} L${bcx},${b.y - 3}`, lx: acx + 5, ly: (a.y + NH + b.y) / 2 + 3 };
    case "U": return { d: `M${acx},${a.y} L${bcx},${b.y + NH + 3}`, lx: acx + 5, ly: (a.y + b.y + NH) / 2 + 3 };
    case "arc": { const y = a.y - 12; return { d: `M${acx},${a.y} L${acx},${y} L${bcx + 18},${y} L${bcx + 18},${b.y - 3}`, lx: (acx + bcx + 18) / 2, ly: y - 4 }; }
    case "under": { const y = a.y + NH + 14; return { d: `M${acx},${a.y + NH} L${acx},${y} L${bcx},${y} L${bcx},${b.y + NH + 3}`, lx: (acx + bcx) / 2, ly: y + 11 }; }
  }
}

const EDGE_STROKE: Record<EdgeState, string> = {
  idle: "var(--color-line-strong)", done: "var(--color-fg-2)", active: "var(--color-teal)", skipped: "var(--color-line)",
};

export default function Diagram({ system, nodeStatus, visits, edgeStatus, animate, errorNode }: {
  system: "chaining" | "agentic";
  nodeStatus: (id: string) => NodeStatus;
  visits: Record<string, number>;
  edgeStatus: (key: string) => EdgeState;
  animate: boolean;
  errorNode?: string | null;
}) {
  const g = system === "chaining" ? CHAIN : AGENT;
  const width = PX * 2 + 4 * W + NW;
  const height = AGENT.top + (AGENT.rows - 1) * RH + NH + 22; // same canvas height for both pipelines
  const pos = Object.fromEntries(g.nodes.map((n) => [n.id, box(n, g.top)]));
  const markerId = (s: EdgeState) => `arrow-${system}-${s}`;
  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full min-w-[520px]" role="img"
        aria-label={`${system === "chaining" ? "Prompt chaining" : "Bounded-agentic"} execution diagram`}>
        <defs>
          {(["idle", "done", "active", "skipped"] as EdgeState[]).map((s) => (
            <marker key={s} id={markerId(s)} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" fill={EDGE_STROKE[s]} />
            </marker>
          ))}
        </defs>
        {g.edges.map((e) => {
          const key = edgeKey(e.from, e.to);
          const s = edgeStatus(key);
          const p = pathFor(e, pos[e.from], pos[e.to]);
          return (
            <g key={key} data-edge={key} data-state={s}>
              <path d={p.d} fill="none" stroke={EDGE_STROKE[s]} strokeWidth={s === "active" ? 1.8 : s === "done" ? 1.4 : 1}
                strokeDasharray={s === "skipped" ? "3 3" : undefined} className={s === "active" && animate ? "edge-active" : undefined}
                markerEnd={`url(#${markerId(s)})`} />
              {e.label && (
                <text x={p.lx} y={p.ly} fontSize="9.5" textAnchor={e.route === "D" || e.route === "U" ? "start" : "middle"}
                  fill={s === "done" || s === "active" ? "var(--color-fg-2)" : "var(--color-faint)"} className="font-sans">{e.label}</text>
              )}
            </g>
          );
        })}
        {g.nodes.map((n) => {
          const { x, y } = pos[n.id];
          const st: NodeStatus = errorNode === n.id ? "error" : nodeStatus(n.id);
          const fill = st === "active" ? "var(--color-teal-dim)" : st === "done" ? "var(--color-surface-3)" : st === "error" ? "var(--color-red-dim)" : st === "skipped" ? "transparent" : "var(--color-surface-2)";
          const stroke = st === "active" ? "var(--color-teal)" : st === "error" ? "var(--color-red)" : st === "done" ? "var(--color-line-strong)" : "var(--color-line)";
          const text = st === "skipped" ? "var(--color-faint)" : st === "pending" ? "var(--color-muted)" : "var(--color-fg)";
          const v = visits[n.id] ?? 0;
          return (
            <g key={n.id} data-node={n.id} data-state={st} opacity={st === "skipped" ? 0.6 : 1}>
              <rect x={x} y={y} width={NW} height={NH} rx="5" fill={fill} stroke={stroke} strokeWidth={st === "active" || st === "error" ? 1.5 : 1}
                strokeDasharray={st === "skipped" ? "3 3" : undefined} />
              <rect x={x + 0.5} y={y + 6} width="2.5" height={NH - 12} rx="1" fill={KIND_COLOR[n.kind]} opacity={st === "skipped" ? 0.4 : 0.9} />
              <text x={x + 10} y={y + 17} fontSize="11.5" fontWeight="600" fill={text} className="font-sans">{n.label}</text>
              <text x={x + 10} y={y + 31} fontSize="8.5" letterSpacing="0.04em" fill={st === "skipped" ? "var(--color-faint)" : "var(--color-muted)"} className="font-sans">{n.caption}</text>
              {st === "active" && <circle cx={x + NW - 9} cy={y + 9} r="3" fill="var(--color-teal)" className={animate ? "dot-active" : undefined} />}
              {st === "done" && v > 1 && <text x={x + NW - 6} y={y + 13} fontSize="9" textAnchor="end" fill="var(--color-muted)" className="font-mono">×{v}</text>}
              {st === "done" && v <= 1 && <path d={`M${x + NW - 14},${y + 9} l3,3 l5,-6`} fill="none" stroke="var(--color-teal)" strokeWidth="1.3" opacity="0.7" />}
              {st === "error" && <text x={x + NW - 8} y={y + 14} fontSize="11" textAnchor="end" fill="var(--color-red)" fontWeight="700">!</text>}
            </g>
          );
        })}
        {g.note && <text x={PX} y={g.top + RH + NH / 2 + 4} fontSize="10" fill="var(--color-faint)" className="font-sans">{g.note}</text>}
      </svg>
    </div>
  );
}

export function DiagramLegend() {
  const item = (fill: string, stroke: string, label: string, dash?: boolean) => (
    <span className="inline-flex items-center gap-1.5">
      <svg width="16" height="10" aria-hidden><rect x="0.5" y="0.5" width="15" height="9" rx="2" fill={fill} stroke={stroke} strokeDasharray={dash ? "2 2" : undefined} /></svg>{label}
    </span>
  );
  const kind = (c: string, l: string) => <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-[3px] rounded-sm" style={{ background: c }} />{l}</span>;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
      <span className="text-faint">Type</span>{kind(KIND_COLOR.llm, "LLM call")}{kind(KIND_COLOR.tool, "Tool")}{kind(KIND_COLOR.check, "Controller check")}{kind(KIND_COLOR.end, "Terminal")}
      <span className="ml-2 text-faint">Status</span>
      {item("var(--color-surface-2)", "var(--color-line)", "Not reached")}
      {item("var(--color-teal-dim)", "var(--color-teal)", "Active")}
      {item("var(--color-surface-3)", "var(--color-line-strong)", "Executed")}
      {item("transparent", "var(--color-line)", "Skipped", true)}
    </div>
  );
}
