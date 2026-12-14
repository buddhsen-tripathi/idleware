import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { webgpuInfo } from "@/lib/client/embedder";
import { ProviderRuntime, type BatchLog, type ProviderState } from "@/lib/client/provider";
import type { Backend } from "@/lib/config";
import type { providerSummary } from "@/lib/server/scheduler";

type ProviderAccount = ReturnType<typeof providerSummary> & { inPool: boolean };

export function useProvider(wallet: string | null) {
  const [gpu, setGpu] = useState<Awaited<ReturnType<typeof webgpuInfo>> | null>(null);
  const [backend, setBackend] = useState<Backend>("gpu");
  const [state, setState] = useState<ProviderState | null>(null);
  const [log, setLog] = useState<BatchLog[]>([]);
  const [me, setMe] = useState<ProviderAccount | null>(null);
  const runtime = useRef<ProviderRuntime | null>(null);

  useEffect(() => {
    webgpuInfo().then((g) => {
      setGpu(g);
      if (!g.available) setBackend("cpu");
    });
    return () => {
      runtime.current?.stop();
    };
  }, []);

  const loadMe = useCallback(
    () =>
      api<ProviderAccount>("/api/providers/me")
        .then(setMe)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    if (!wallet) return;
    loadMe();
    const t = setInterval(loadMe, 5000);
    return () => clearInterval(t);
  }, [loadMe, wallet]);

  const start = async (b: Backend) => {
    await runtime.current?.stop();
    setBackend(b);
    const r = new ProviderRuntime(b, setState, (l) => setLog((x) => [l, ...x].slice(0, 100)));
    runtime.current = r;
    await r.start();
    loadMe();
  };

  return {
    gpu, backend, setBackend, state, log, me, start,
    resume: () => runtime.current?.resume(),
    pause: () => runtime.current?.pause(),
    stop: () => runtime.current?.stop(),
  };
}
