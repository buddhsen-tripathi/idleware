"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import { useSession } from "@/components/Session";
import { RequireSession } from "@/components/WalletButton";
import { Button, Card, Notice, short } from "@/components/ui";
import { api } from "@/lib/client/api";
import { confirmTx } from "@/lib/client/jobs";
import { ensureChain, errorMessage, walletClient } from "@/lib/client/wallet";
import { explorerTx } from "@/lib/config";
import { escrowAbi } from "@/lib/escrowAbi";

const path = "/api/escrow/setup";

export default function SetupPage() {
  const { wallet } = useSession();
  return (
    <RequireSession title="Set up escrow">{wallet && <Setup key={wallet} wallet={wallet as Address} />}</RequireSession>
  );
}

function Setup({ wallet }: { wallet: Address }) {
  const { canSetup, escrow, mismatch, refreshEscrow } = useSession();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [hash, setHash] = useState("");
  const [recover, setRecover] = useState(false);
  const key = `idleware:sepolia:deployment:${wallet}`;
  useEffect(() => {
    try {
      const pending = localStorage.getItem(key);
      if (pending) {
        setHash(pending);
        setRecover(true);
      }
    } catch {
      /* Storage may be blocked in a private window. */
    }
  }, [key]);

  if (escrow)
    return (
      <Card title="Escrow ready">
        <p className="mono mb-4 text-xs wrap-anywhere">{escrow.address}</p>
        <Link className="font-medium text-accent" href="/requester">
          New job →
        </Link>
      </Card>
    );
  if (!canSetup) return <Notice>Setup is disabled. Ask the coordinator to configure escrow.</Notice>;

  async function setup() {
    setError("");
    try {
      let txHash = hash as Hex;
      if (!recover) {
        setBusy("Checking Sepolia…");
        const { bytecode } = await api<{ bytecode: Hex }>(path, { body: {} });
        await ensureChain();
        setBusy("Confirm in MetaMask…");
        txHash = await walletClient().deployContract({ abi: escrowAbi, bytecode, account: wallet });
        setHash(txHash);
        setRecover(true);
        try {
          localStorage.setItem(key, txHash);
        } catch {
          /* Continue verification in this tab. */
        }
      }
      setBusy("Verifying deployment…");
      await confirmTx(path, txHash);
      await refreshEscrow();
      try {
        localStorage.removeItem(key);
      } catch {
        /* Optional recovery cache. */
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy("");
    }
  }

  const valid = /^0x[0-9a-fA-F]{64}$/.test(hash);
  return (
    <div className="max-w-xl space-y-5">
      <h1>Set up escrow</h1>
      <Card title="EmbeddingEscrow · Sepolia">
        <div className="space-y-4">
          <p className="text-muted">
            Deploy once for everyone using this server. Your wallet pays Sepolia gas only. No job deposit is sent.
          </p>
          {recover && (
            <label className="block">
              Deployment transaction hash
              <input
                className="field mono mt-1 text-xs"
                placeholder="0x…"
                value={hash}
                disabled={!!busy}
                onChange={(e) => setHash(e.target.value.trim())}
              />
            </label>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={mismatch || (recover && !valid)} busy={!!busy} onClick={setup}>
              {busy || (recover ? "Verify deployment" : "Deploy with MetaMask")}
            </Button>
            {valid && (
              <a className="mono text-xs text-accent underline" target="_blank" rel="noreferrer" href={explorerTx(hash)!}>
                {short(hash)} ↗
              </a>
            )}
          </div>
          {error && <Notice tone="bad">{error}</Notice>}
          {!busy && (
            <button
              className="text-[13px] text-muted underline"
              onClick={() => {
                setRecover(!recover);
                setError("");
              }}
            >
              {recover ? "Deploy a new contract" : "Already deployed with this wallet?"}
            </button>
          )}
        </div>
      </Card>
    </div>
  );
}
