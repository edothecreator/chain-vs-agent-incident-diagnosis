import type { NodeStatus } from "./trace";
import { edgeKey, nodeSequence } from "./trace";
import type { Pipe } from "./useRun";
import { isTerminal } from "./useRun";
import type { Ev, System } from "./types";

export type ReplayState = { mode: "live" | "replay"; playing: boolean; cursor: number };

export type View = {
  shown: Ev[];
  complete: boolean;           // the whole recorded trace is on screen and the run is terminal
  active: string | null;       // node currently executing (live) or at the replay cursor
  animate: boolean;            // motion allowed: only while live-running or replay-playing
  errorNode: string | null;
  visits: Record<string, number>;
  nodeStatus: (id: string) => NodeStatus;
  edgeStatus: (key: string) => "idle" | "done" | "active" | "skipped";
};

export function viewOf(system: System, pipe: Pipe, replay: ReplayState): View {
  const shown = replay.mode === "replay" ? pipe.events.slice(0, replay.cursor) : pipe.events;
  const terminal = isTerminal(pipe.exec);
  const complete = terminal && shown.length >= pipe.events.length;
  const seq = nodeSequence(shown, system);
  const visits: Record<string, number> = {};
  for (const n of seq) visits[n] = (visits[n] ?? 0) + 1;
  const last = seq[seq.length - 1] ?? null;
  // Active only while execution is live, or while the replay has not reached the end of the trace.
  const liveRunning = replay.mode === "live" && pipe.exec === "running";
  const replayMid = replay.mode === "replay" && shown.length < pipe.events.length;
  const active = (liveRunning || replayMid) ? last : null;
  const animate = !!active && (liveRunning || (replayMid && replay.playing));
  const errorNode = complete && pipe.exec === "failed" ? last : null;
  const traversed = new Set<string>();
  for (let i = 1; i < seq.length; i++) traversed.add(edgeKey(seq[i - 1], seq[i]));
  const activeEdge = active && seq.length > 1 ? edgeKey(seq[seq.length - 2], seq[seq.length - 1]) : null;
  return {
    shown, complete, active, animate, errorNode, visits,
    nodeStatus: (id) => (id === active ? "active" : visits[id] ? "done" : complete ? "skipped" : "pending"),
    edgeStatus: (key) => (key === activeEdge ? "active" : traversed.has(key) ? "done" : complete ? "skipped" : "idle"),
  };
}
