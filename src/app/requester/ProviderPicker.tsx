import { Cpu, Gpu, Layers } from "lucide-react";
import { useEffect, useState } from "react";
import { useSession } from "@/components/Session";
import { Badge, Notice, ms, short } from "@/components/ui";
import { api } from "@/lib/client/api";
import { errorMessage } from "@/lib/client/wallet";
import { COMPUTE_MODES, type ComputeMode } from "@/lib/config";
import type { ProviderView } from "@/lib/server/providers";

const modes = { auto: { label: "Auto", Icon: Layers }, cpu: { label: "CPU", Icon: Cpu }, gpu: { label: "GPU", Icon: Gpu } };

export function useProviderSelection(reviewing: boolean) {
  const { wallet } = useSession();
  const [providerError, setProviderError] = useState("");
  const [compute, setCompute] = useState<ComputeMode>("auto");
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [counts, setCounts] = useState<Record<ComputeMode, number>>({ auto: 0, cpu: 0, gpu: 0 });
  const [selected, setSelected] = useState<string[]>([]);

  // Ready providers, refreshed every 5 s.
  useEffect(() => {
    setSelected([]);
    setProviders([]);
    setProviderError("");
    if (!wallet) return;
    let stop = false;
    const load = async () => {
      try {
        const r = await api<{ providers: ProviderView[]; counts: Record<ComputeMode, number> }>(
          `/api/providers?compute=${compute}`,
        );
        if (stop) return;
        setProviderError("");
        setProviders(r.providers);
        setCounts(r.counts);
      } catch (err) {
        if (!stop) setProviderError(errorMessage(err));
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [compute, wallet]);

  // Drop selections that are no longer eligible for the chosen compute mode.
  useEffect(() => {
    if (!reviewing) setSelected((s) => s.filter((w) => providers.some((p) => p.wallet === w)));
  }, [providers, reviewing]);

  const toggleProvider = (w: string) => setSelected((s) => (s.includes(w) ? s.filter((x) => x !== w) : [...s, w]));

  const available =
    !providerError &&
    selected.length > 0 &&
    selected.every((w) => providers.some((p) => p.wallet === w));
  return { wallet, providers, counts, compute, setCompute, providerError, selected, toggleProvider, available };
}

export function ProviderPicker({ selection }: { selection: ReturnType<typeof useProviderSelection> }) {
  const { wallet, providers, counts, compute, setCompute, providerError, selected, toggleProvider } = selection;
  return (
    <section className="space-y-3 border-t border-line pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2>Providers</h2>
          <p className="mt-1 text-[13px] text-muted">
            {!wallet
              ? "Connect your wallet to see available providers."
              : providers.length
                ? "Select one or two wallets."
                : "No providers ready for this mode."}
          </p>
        </div>
        <div className="segments" role="group" aria-label="Compute">
          {COMPUTE_MODES.map((c) => {
            const { label, Icon } = modes[c];
            return (
              <button
                key={c}
                aria-pressed={compute === c}
                onClick={() => setCompute(c)}
                title={c === "auto" ? "CPU and GPU" : `${label} only`}
              >
                <Icon size={15} />
                {label}
                {wallet && !providerError && (
                  <span className="text-xs tabular-nums text-muted" aria-label={`${counts[c]} ready`}>
                    {counts[c]}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {providerError && <Notice tone="bad">{providerError}</Notice>}
      {wallet && providers.length > 0 && (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line">
          {providers.map((p) => (
            <label
              key={p.wallet}
              className="flex cursor-pointer flex-wrap items-center gap-2.5 px-3 py-3 hover:bg-surface has-checked:bg-accent/4"
            >
              <input
                type="checkbox"
                className="size-4"
                checked={selected.includes(p.wallet)}
                disabled={selected.length >= 2 && !selected.includes(p.wallet)}
                onChange={() => toggleProvider(p.wallet)}
              />
              <span className="mono text-[13px]" title={p.wallet}>
                {short(p.wallet)}
              </span>
              <Badge>{p.backend.toUpperCase()}</Badge>
              <span className="ml-auto text-[13px] tabular-nums" title={`Cold start ${ms(p.coldStartMs)}`}>
                {p.warmRate.toFixed(1)} <span className="text-muted">texts/s</span>
              </span>
            </label>
          ))}
        </div>
      )}
    </section>
  );
}
