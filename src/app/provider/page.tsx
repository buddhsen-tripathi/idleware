"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Credits } from "@/components/Credits";
import { RequireSession } from "@/components/WalletButton";
import { Badge, Button, Card, Notice, Stat, ms } from "@/components/ui";
import { api } from "@/lib/client/api";
import { webgpuInfo } from "@/lib/client/embedder";
import { ProviderRuntime, type BatchLog, type ProviderState } from "@/lib/client/provider";
import { BATCH_SIZE, MODEL_ID, formatEth, type Backend } from "@/lib/config";

interface Me {
  inPool: boolean;
  provider: { backend: Backend; warmRate: number; ready: boolean } | null;
  active: { leaseId: string; expiresAt: number; rows: number } | null;
  jobs: { jobId: string; status: string; unit: string; accepted: number }[];
  batches: Record<string, number>;
}

export default function ProviderPage() {
  return (
    <RequireSession>
      <ProviderView />
    </RequireSession>
  );
}

const PHASE_TEXT: Record<ProviderState["phase"], string> = {
  idle: "Not sharing",
  loading: "Loading model…",
  qualifying: "Running test batch…",
  ready: "Ready",
  working: "Computing a batch",
  paused: "Paused",
  stopped: "Stopped",
  error: "Error",
};

function ProviderView() {
  const [gpu, setGpu] = useState<{ available: boolean; adapter?: string; reason?: string } | null>(null);
  const [backend, setBackend] = useState<Backend>("gpu");
  const [state, setState] = useState<ProviderState | null>(null);
  const [log, setLog] = useState<BatchLog[]>([]);
  const [me, setMe] = useState<Me | null>(null);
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

  const loadMe = useCallback(() => api<Me>("/api/providers/me").then(setMe).catch(() => {}), []);
  useEffect(() => {
    loadMe();
    const t = setInterval(loadMe, 5000);
    return () => clearInterval(t);
  }, [loadMe]);

  const start = async (b: Backend) => {
    await runtime.current?.stop();
    setBackend(b);
    const r = new ProviderRuntime(b, setState, (l) => setLog((x) => [l, ...x].slice(0, 100)));
    runtime.current = r;
    await r.start();
    loadMe();
  };

  const running = state && ["loading", "qualifying", "ready", "working", "paused"].includes(state.phase);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-5">
        <h1 className="text-2xl font-semibold tracking-tight">Share this browser</h1>
        {me && !me.inPool && <Notice tone="bad">This wallet is not in the class provider pool. Ask the coordinator to add it.</Notice>}

        <Card title="Device">
          <div className="space-y-3 text-sm">
            <p className="text-black/70">
              Runs {MODEL_ID} (float32) in a Web Worker in this tab. Jobs send batches of up to {BATCH_SIZE} public passages;
              one batch at a time. Sharing uses your device only while this tab is open and active — no fixed share of your GPU
              is reserved or promised.
            </p>
            <div className="flex flex-wrap gap-2">
              <label className={`flex items-center gap-2 rounded-md border px-3 py-2 ${backend === "gpu" ? "border-accent bg-accent/5" : "border-black/15"} ${!gpu?.available ? "opacity-50" : ""}`}>
                <input type="radio" disabled={!gpu?.available || !!running} checked={backend === "gpu"} onChange={() => setBackend("gpu")} />
                GPU (WebGPU)
                {gpu?.available ? <span className="text-xs text-black/50">{gpu.adapter}</span> : <span className="text-xs text-black/50">{gpu?.reason ?? "checking…"}</span>}
              </label>
              <label className={`flex items-center gap-2 rounded-md border px-3 py-2 ${backend === "cpu" ? "border-accent bg-accent/5" : "border-black/15"}`}>
                <input type="radio" disabled={!!running} checked={backend === "cpu"} onChange={() => setBackend("cpu")} />
                CPU (WebAssembly)
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              {!running && <Button onClick={() => start(backend)}>Start Sharing</Button>}
              {state?.phase === "paused" ? (
                <Button variant="secondary" onClick={() => runtime.current?.resume()}>Resume</Button>
              ) : (
                running && <Button variant="secondary" disabled={state?.phase === "loading" || state?.phase === "qualifying"} onClick={() => runtime.current?.pause()}>Pause</Button>
              )}
              {running && <Button variant="danger" onClick={() => runtime.current?.stop()}>Stop</Button>}
            </div>
            {state?.phase === "error" && (
              <Notice tone="bad">
                {state.error}
                {state.offerCpu && (
                  <div className="mt-2 flex items-center gap-2">
                    <span>WebGPU did not work on this device. Run on CPU instead? It is slower and uses more battery.</span>
                    <Button variant="secondary" onClick={() => start("cpu")}>Use CPU mode</Button>
                  </div>
                )}
              </Notice>
            )}
          </div>
        </Card>

        {state && (
          <Card title="Status" right={<Badge tone={state.phase === "working" ? "accent" : state.phase === "ready" ? "good" : state.phase === "error" ? "bad" : "neutral"}>{PHASE_TEXT[state.phase]}</Badge>}>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Stat label="Backend" value={state.backend.toUpperCase()} />
              <Stat label="Cold start" value={ms(state.coldStartMs)} hint={state.download !== undefined ? `download ${state.download.toFixed(0)}%` : "model load"} />
              <Stat label="First inference" value={ms(state.firstInferenceMs)} hint="test batch, untimed for rate" />
              <Stat label="Warm-up rate" value={state.warmRate ? `${state.warmRate.toFixed(1)}/s` : "–"} hint={state.liveRate ? `last batch ${state.liveRate.toFixed(1)}/s` : "texts per second"} />
              <Stat label="Test batch match" value={state.minCosine ? state.minCosine.toFixed(5) : "–"} hint="min cosine vs reference" />
              <Stat label="Texts submitted" value={state.processed} />
              <Stat label="Batches" value={state.batches} />
              <Stat label="Active batch" value={state.current ? `${state.current.rows} rows` : "–"} />
            </div>
            {state.waiting && <p className="mt-2 text-xs text-black/55">{state.waiting}</p>}
          </Card>
        )}

        {log.length > 0 && (
          <Card title="Batches this session">
            <table className="w-full text-xs">
              <thead className="text-left text-black/55"><tr><th>Time</th><th>Batch</th><th>Rows</th><th>Compute</th><th>Outcome</th></tr></thead>
              <tbody>
                {log.map((l) => (
                  <tr key={`${l.leaseId}-${l.at}`} className="border-t border-black/5">
                    <td className="py-1">{new Date(l.at).toLocaleTimeString()}</td>
                    <td className="mono">{l.leaseId.slice(0, 8)}</td>
                    <td>{l.rows}</td>
                    <td>{ms(l.ms)}</td>
                    <td>{l.outcome}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </div>

      <div className="space-y-5">
        <Card title="Accepted work">
          {!me || me.jobs.length === 0 ? (
            <p className="text-sm text-black/50">Nothing accepted yet.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {me.jobs.map((j) => (
                <li key={j.jobId} className="flex items-center justify-between">
                  <span className="mono">{j.jobId.slice(0, 8)}</span>
                  <span>
                    {j.accepted} texts · {formatEth(BigInt(j.accepted) * BigInt(j.unit))} <Badge tone={j.status === "settled" ? "good" : "neutral"}>{j.status}</Badge>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-black/55">
            Accepted texts are paid only when the requester settles before the deadline. The contract enforces the arithmetic
            but trusts the requester&apos;s counts; a requester who never settles can let the job expire and recover the deposit.
          </p>
        </Card>
        <Credits />
      </div>
    </div>
  );
}
