"use client";
import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { errorMessage, escrow } from "@/lib/client/wallet";
import { explorerTx, formatEth } from "@/lib/config";
import { useSession } from "./Session";
import { Button, Card, Notice } from "./ui";

/** On-chain escrow credit for the signed-in wallet, with a withdraw button. */
export function Credits() {
  const { wallet } = useSession();
  const [credit, setCredit] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!wallet) return;
    try {
      setCredit(await escrow.credits(wallet as Address));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [wallet]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);

  const withdraw = async () => {
    if (!wallet) return;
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

  const url = lastTx ? explorerTx(lastTx) : null;
  return (
    <Card title="Escrow credit">
      <div className="mono text-2xl font-semibold">{credit === null ? "–" : formatEth(credit)} <span className="text-sm text-black/50">test ETH</span></div>
      <p className="mt-1 text-xs text-black/55">Settlements and refunds credit balances inside the escrow. Withdraw sends them to your wallet (gas applies).</p>
      <div className="mt-3 flex items-center gap-2">
        <Button variant="secondary" disabled={!credit} busy={busy} onClick={withdraw}>Withdraw</Button>
        <Button variant="ghost" onClick={load}>Refresh</Button>
      </div>
      {lastTx && (
        <p className="mt-2 text-xs">
          Withdrawn: {url ? <a className="mono text-accent underline" href={url} target="_blank" rel="noreferrer">{lastTx.slice(0, 10)}…</a> : <span className="mono">{lastTx.slice(0, 10)}…</span>}
        </p>
      )}
      {error && <div className="mt-2"><Notice tone="bad">{error}</Notice></div>}
    </Card>
  );
}
