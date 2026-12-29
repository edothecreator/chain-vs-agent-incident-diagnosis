"use client";
/**
 * Run lifecycle for the arena: idle -> running -> completed | failed | cancelled, tracked per pipeline.
 *
 * - Every combined run gets a run ID; each pipeline stream is tagged `${runId}:${system}`.
 * - Messages are applied only if they carry the current run ID (late events from a superseded run are dropped),
 *   and a pipeline that reached a terminal state never changes again.
 * - Starting a new run, cancelling, or unmounting aborts the open streams and asks the API to stop the pipelines.
 * - A stream that closes without a terminal message becomes "failed" (see streamRun), never "running" forever.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { cancelRun, streamRun } from "./api";
import type { Backend, Ev, StreamResult, System } from "./types";

export type Exec = "idle" | "running" | "completed" | "failed" | "cancelled";
export const SYSTEMS: System[] = ["chaining", "agentic"];
export type Pipe = { runId: string | null; exec: Exec; events: Ev[]; result?: StreamResult; error?: string; started?: number; ended?: number };
export type RunMeta = { runId: string; itemId: string; seed: number; backend: Backend; model?: string; started: number };

const IDLE: Pipe = { runId: null, exec: "idle", events: [] };
export const isTerminal = (e: Exec) => e === "completed" || e === "failed" || e === "cancelled";

export function useArenaRun() {
  const [meta, setMeta] = useState<RunMeta | null>(null);
  const [pipes, setPipes] = useState<Record<System, Pipe>>({ chaining: IDLE, agentic: IDLE });
  const current = useRef<string | null>(null);
  const controllers = useRef<AbortController[]>([]);
  const live = useRef<Set<string>>(new Set());   // pipeline stream IDs that have not reached a terminal state

  /** Abort the streams of the current run and ask the backend to stop pipelines that are still running. */
  const detach = useCallback(() => {
    const runId = current.current;
    controllers.current.forEach((c) => c.abort());
    controllers.current = [];
    for (const pid of live.current) cancelRun(pid).catch(() => { /* finished meanwhile */ });
    live.current.clear();
    current.current = null;
    return runId;
  }, []);

  const apply = useCallback((runId: string, sys: System, f: (p: Pipe) => Pipe) => {
    if (current.current !== runId) return;                       // superseded run: drop
    setPipes((ps) => {
      const p = ps[sys];
      if (p.runId !== runId || p.exec !== "running") return ps;   // stale or already terminal
      return { ...ps, [sys]: f(p) };
    });
  }, []);

  const start = useCallback((itemId: string, seed: number, backend: Backend, model?: string) => {
    detach();
    const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    current.current = runId;
    const t = performance.now();
    setMeta({ runId, itemId, seed, backend, model, started: t });
    setPipes({ chaining: { runId, exec: "running", events: [], started: t }, agentic: { runId, exec: "running", events: [], started: t } });
    for (const sys of SYSTEMS) {
      const ac = new AbortController();
      const pid = `${runId}:${sys}`;
      controllers.current.push(ac);
      live.current.add(pid);
      void streamRun(itemId, pid, { system: sys, seed, backend, model }, ac.signal, (m) => {
        if (m.type === "result" || m.type === "error" || m.type === "cancelled") live.current.delete(pid);
        switch (m.type) {
          case "event": apply(runId, sys, (p) => ({ ...p, events: [...p.events, m.event] })); break;
          case "result": apply(runId, sys, (p) => ({ ...p, exec: "completed", result: m, ended: performance.now() })); break;
          case "error": apply(runId, sys, (p) => ({ ...p, exec: "failed", error: m.message, ended: performance.now() })); break;
          case "cancelled": apply(runId, sys, (p) => ({ ...p, exec: "cancelled", error: "Cancelled on the server.", ended: performance.now() })); break;
        }
      });
    }
    return runId;
  }, [apply, detach]);

  const cancel = useCallback(() => {
    const runId = detach();
    if (!runId) return;
    const now = performance.now();
    setPipes((ps) => {
      const next = { ...ps };
      for (const s of SYSTEMS) if (ps[s].runId === runId && ps[s].exec === "running")
        next[s] = { ...ps[s], exec: "cancelled", ended: now, error: "Cancelled. The backend stops at its next step; a model call already in flight finishes first." };
      return next;
    });
  }, [detach]);

  const reset = useCallback(() => {
    detach();
    setMeta(null);
    setPipes({ chaining: IDLE, agentic: IDLE });
  }, [detach]);

  useEffect(() => () => { detach(); }, [detach]);   // unmount: close streams, stop backend work

  const running = SYSTEMS.some((s) => pipes[s].exec === "running");
  const settled = !!meta && SYSTEMS.every((s) => isTerminal(pipes[s].exec));
  return { meta, pipes, start, cancel, reset, running, settled };
}
