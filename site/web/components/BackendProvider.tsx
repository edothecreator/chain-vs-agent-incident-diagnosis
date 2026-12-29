"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getBackends } from "@/lib/api";
import type { Backend, Backends } from "@/lib/types";
import { errMsg } from "@/lib/types";

export const OLLAMA_MODEL = "qwen3:1.7b";

type Ctx = {
  backend: Backend; setBackend: (b: Backend) => void; model: string;
  status: Backends | null; statusError: string | null; checking: boolean; refresh: () => void;
  ollamaReady: boolean;
};
const C = createContext<Ctx | null>(null);

export function BackendProvider({ children }: { children: ReactNode }) {
  const [backend, setB] = useState<Backend>("mock");
  const [status, setStatus] = useState<Backends | null>(null);
  const [statusError, setErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const refresh = useCallback(() => {
    setChecking(true);
    getBackends(OLLAMA_MODEL).then((s) => { setStatus(s); setErr(null); })
      .catch((e) => { setStatus(null); setErr(errMsg(e)); })
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    const saved = window.localStorage.getItem("arena.backend");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a persisted choice after hydration
    if (saved === "ollama" || saved === "mock") setB(saved);
    refresh();
  }, [refresh]);

  const setBackend = useCallback((b: Backend) => {
    setB(b); window.localStorage.setItem("arena.backend", b);
    if (b === "ollama") refresh();
  }, [refresh]);

  const ollamaReady = !!status?.ollama.reachable && !!status?.ollama.model_present;
  return <C.Provider value={{ backend, setBackend, model: OLLAMA_MODEL, status, statusError, checking, refresh, ollamaReady }}>{children}</C.Provider>;
}

export function useBackend() {
  const c = useContext(C);
  if (!c) throw new Error("useBackend outside BackendProvider");
  return c;
}
