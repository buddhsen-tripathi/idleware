"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ProviderRuntime, type BatchLog, type ProviderState } from "@/lib/client/provider";
import type { Backend } from "@/lib/config";
import { useSession } from "./Session";

function useSharingRuntime() {
  const { wallet, mismatch } = useSession();
  const [state, setState] = useState<ProviderState | null>(null);
  const [log, setLog] = useState<BatchLog[]>([]);
  const runtime = useRef<ProviderRuntime | null>(null);

  // Sharing belongs to this tab and signed-in wallet, independent of the current page.
  useEffect(() => {
    setState(null);
    setLog([]);
    return () => {
      const old = runtime.current;
      runtime.current = null;
      void old?.stop();
    };
  }, [wallet, mismatch]);

  const running = !!state && state.phase !== "idle" && state.phase !== "stopped" && state.phase !== "error";
  function start(backend: Backend) {
    if (!wallet || mismatch || running) return;
    const worker = new ProviderRuntime(
      backend,
      (next) => {
        if (runtime.current === worker) setState(next);
      },
      (entry) => {
        if (runtime.current === worker) setLog((history) => [entry, ...history].slice(0, 100));
      },
    );
    runtime.current = worker;
    void worker.start();
  }

  return {
    state, log, running, start,
    resume: () => runtime.current?.resume(),
    pause: () => runtime.current?.pause(),
    stop: () => runtime.current?.stop(),
  };
}

const Sharing = createContext<ReturnType<typeof useSharingRuntime> | null>(null);

export function SharingProvider({ children }: { children: ReactNode }) {
  const sharing = useSharingRuntime();
  return <Sharing.Provider value={sharing}>{children}</Sharing.Provider>;
}

export function useSharing() {
  const sharing = useContext(Sharing);
  if (!sharing) throw new Error("useSharing outside SharingProvider");
  return sharing;
}
