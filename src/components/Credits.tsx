"use client";
import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { errorMessage } from "@/lib/client/wallet";
import { explorerTx, formatEth } from "@/lib/config";
import { useSession } from "./Session";
import { Button, Notice } from "./ui";
import { RefreshCw } from "lucide-react";

/** On-chain escrow credit for the signed-in wallet, with a withdraw button. */
export function Credits() {
  const { wallet, escrow } = useSession();
  const [credit, setCredit] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!wallet || !escrow) return;
    try {
      setCredit(await escrow.credits(wallet as Address));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [wallet, escrow]);

  useEffect(() => {
    if (!escrow) return;
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load, escrow]);

  const withdraw = async () => {
    if (!wallet || !escrow) return;
    setBusy(true);
    setError(null);
    try {
      const tx = await escrow.withdraw(wallet as Address);
      setLastTx(tx);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!escrow) return null;
  const url = lastTx ? explorerTx(lastTx) : null;
  return (
    <section className="px-5 pb-5">
      <div className="flex items-center justify-between text-xs text-muted">
        Escrow credit
        <button className="icon-button" onClick={load} title="Refresh credit" aria-label="Refresh credit">
          <RefreshCw size={14} />
        </button>
      </div>
      <p className="mb-2 font-medium tabular-nums">
        {credit === null ? "–" : formatEth(credit)} <span className="text-xs text-muted">test ETH</span>
      </p>
      <Button className="w-full" variant="secondary" disabled={!credit} busy={busy} onClick={withdraw}>
        Withdraw
      </Button>
      {!!credit && <p className="mt-2 text-xs text-muted">Wallet transfer requires gas.</p>}
      {lastTx && (
        <p className="mt-2 text-xs">
          Withdrawn{" "}
          {url ? (
            <a className="mono text-accent underline" href={url} target="_blank" rel="noreferrer">
              {lastTx.slice(0, 10)}…
            </a>
          ) : (
            <span className="mono">{lastTx.slice(0, 10)}…</span>
          )}
        </p>
      )}
      {error && (
        <div className="mt-2">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}
    </section>
  );
}
