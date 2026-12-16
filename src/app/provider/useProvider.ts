import { useEffect, useState } from "react";
import { useSharing } from "@/components/Sharing";
import { api } from "@/lib/client/api";
import { webgpuInfo } from "@/lib/client/embedder";
import type { Backend } from "@/lib/config";
import type { providerSummary } from "@/lib/server/scheduler";

type ProviderAccount = ReturnType<typeof providerSummary> & { inPool: boolean };

export function useProvider(wallet: string | null) {
  const sharing = useSharing();
  const { running, state } = sharing;
  const [gpu, setGpu] = useState<Awaited<ReturnType<typeof webgpuInfo>> | null>(null);
  const [selected, setBackend] = useState<Backend | null>(null);
  const [me, setMe] = useState<ProviderAccount | null>(null);
  const backend = running && state ? state.backend : selected ?? state?.backend ?? (gpu?.available ? "gpu" : "cpu");

  useEffect(() => {
    webgpuInfo().then(setGpu);
  }, []);

  // The summary is for display only. Leasing and heartbeats run independently.
  useEffect(() => {
    if (!wallet) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function load() {
      if (document.hidden || loading) return;
      loading = true;
      clearTimeout(timer);
      try {
        setMe(await api<ProviderAccount>("/api/providers/me", { signal: controller.signal }));
      } catch {
        // A temporary disconnect should not stop a running worker.
      } finally {
        loading = false;
        if (!controller.signal.aborted && running) timer = setTimeout(load, 15_000);
      }
    }
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [wallet, running]);

  return {
    ...sharing, gpu, backend, setBackend, me,
    start: (choice: Backend) => {
      setBackend(choice);
      sharing.start(choice);
    },
  };
}
