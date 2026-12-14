"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/components/Session";
import { Cpu, Gpu, Play, Pause, Square } from "lucide-react";
import { Badge, Button, Card, Notice, Stat, ms } from "@/components/ui";
import { api } from "@/lib/client/api";
import { webgpuInfo } from "@/lib/client/embedder";
import { ProviderRuntime, type BatchLog, type ProviderState } from "@/lib/client/provider";
import { BATCH_SIZE, UNIT_PRICE_WEI, formatEth, type Backend } from "@/lib/config";

interface Me {
  inPool: boolean;
  provider: { backend: Backend; warmRate: number; ready: boolean } | null;
  active: { leaseId: string; expiresAt: number; rows: number } | null;
  jobs: { jobId: string; status: string; unit: string; accepted: number }[];
  batches: Record<string, number>;
}

export default function ProviderPage() {
  const { wallet } = useSession();
  return <ProviderView key={wallet} />;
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
  const { wallet, mismatch } = useSession();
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

  const loadMe = useCallback(
    () =>
      api<Me>("/api/providers/me")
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

  const running = state && ["loading", "qualifying", "ready", "working", "paused"].includes(state.phase);

  const phase = state?.phase ?? "idle";
  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h1>Share this browser</h1>
          <Badge tone={phase === "ready" ? "good" : phase === "working" ? "accent" : phase === "error" ? "bad" : "neutral"}>
            {PHASE_TEXT[phase]}
          </Badge>
        </div>
        <p className="mt-1.5 text-muted">Keep this tab open to process up to {BATCH_SIZE} passages at a time.</p>
      </div>
      {me && !me.inPool && <Notice tone="bad">This wallet isn’t in the class pool. Ask the coordinator to add it.</Notice>}

      <section className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {(["cpu", "gpu"] as const).map((b) => {
            const Icon = b === "cpu" ? Cpu : Gpu;
            return (
              <label
                key={b}
                className={`flex min-w-0 items-center gap-3 rounded-xl border p-4 has-enabled:cursor-pointer ${backend === b ? "border-accent/70 bg-accent/4" : "border-line"}`}
              >
                <Icon size={20} className={backend === b ? "text-accent" : "text-muted"} />
                <span className="min-w-0 grow">
                  <span className="block font-medium">{b === "cpu" ? "CPU" : "GPU"}</span>
                  <span className="block text-xs wrap-anywhere text-muted">
                    {b === "cpu"
                      ? "WebAssembly"
                      : gpu?.available
                        ? `WebGPU · ${gpu.adapter}`
                        : (gpu?.reason ?? "Checking WebGPU…")}
                  </span>
                </span>
                <input
                  name="backend"
                  type="radio"
                  disabled={!!running || (b === "gpu" && !gpu?.available)}
                  checked={backend === b}
                  onChange={() => setBackend(b)}
                />
              </label>
            );
          })}
        </div>
        <p className="max-w-2xl text-[13px] leading-relaxed text-muted">
          {formatEth(UNIT_PRICE_WEI)} test ETH per accepted passage. The requester reports counts and must settle before
          expiry. Otherwise they can reclaim the deposit and you earn nothing.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {!running && (
            <Button
              disabled={!wallet || mismatch || !me?.inPool || (backend === "gpu" && !gpu?.available)}
              onClick={() => start(backend)}
            >
              <Play size={15} />
              Start sharing
            </Button>
          )}
          {!wallet && <span className="text-[13px] text-muted">Connect your wallet to start.</span>}
          {running &&
            (phase === "paused" ? (
              <Button onClick={() => runtime.current?.resume()}>
                <Play size={15} />
                Resume
              </Button>
            ) : (
              <Button
                variant="secondary"
                disabled={phase === "loading" || phase === "qualifying"}
                onClick={() => runtime.current?.pause()}
              >
                <Pause size={15} />
                Pause
              </Button>
            ))}
          {running && (
            <Button variant="secondary" className="text-bad" onClick={() => runtime.current?.stop()}>
              <Square size={14} />
              Stop
            </Button>
          )}
          {state?.waiting && <span className="text-[13px] text-muted">{state.waiting}</span>}
          {state?.download !== undefined && phase === "loading" && (
            <span className="text-muted">{state.download.toFixed(0)}%</span>
          )}
        </div>
        {state?.phase === "error" && (
          <Notice tone="bad">
            {state.error}
            {state.offerCpu && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                CPU mode may use more battery.
                <Button variant="secondary" onClick={() => start("cpu")}>
                  Use CPU
                </Button>
              </div>
            )}
          </Notice>
        )}
      </section>

      {state && (
        <Card title="Session" right={<Badge>{state.backend.toUpperCase()}</Badge>}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat
              label="Warm-up rate"
              value={state.warmRate ? `${state.warmRate.toFixed(1)}/s` : "–"}
              hint={state.liveRate ? `Last batch ${state.liveRate.toFixed(1)}/s` : "Texts per second"}
            />
            <Stat label="Submitted" value={state.processed} />
            <Stat label="Batches" value={state.batches} />
            <Stat label="Active batch" value={state.current ? `${state.current.rows} rows` : "–"} />
          </div>
          <details className="mt-4 border-t border-line pt-3">
            <summary className="text-[13px] text-muted">Device test</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label="Cold start" value={ms(state.coldStartMs)} />
              <Stat label="First inference" value={ms(state.firstInferenceMs)} />
              <Stat label="Min cosine" value={state.minCosine?.toFixed(5) ?? "–"} />
            </div>
          </details>
        </Card>
      )}

      {!!me?.jobs.length && (
        <section className="border-t border-line pt-5">
          <h2>Accepted work</h2>
          <ul className="mt-2 divide-y divide-line text-[13px]">
            {me.jobs.map((j) => (
              <li key={j.jobId} className="flex flex-wrap items-center gap-3 py-3">
                <span className="mono">{j.jobId.slice(0, 8)}</span>
                <Badge tone={j.status === "settled" ? "good" : "neutral"}>{j.status}</Badge>
                <span className="ml-auto text-muted">
                  {j.accepted} passages · {formatEth(BigInt(j.accepted) * BigInt(j.unit))} test ETH
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!log.length && (
        <section>
          <h2>Batch log</h2>
          <div className="mt-2 max-h-80 overflow-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Batch</th>
                  <th>Rows</th>
                  <th>Compute</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {log.map((l) => (
                  <tr key={`${l.leaseId}-${l.at}`} className="border-t border-line">
                    <td>{new Date(l.at).toLocaleTimeString()}</td>
                    <td className="mono">{l.leaseId.slice(0, 8)}</td>
                    <td>{l.rows}</td>
                    <td>{ms(l.ms)}</td>
                    <td>{l.outcome}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
