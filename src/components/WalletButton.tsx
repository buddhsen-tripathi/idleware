"use client";
import { useSession } from "./Session";
import { Button, short } from "./ui";
import { hasMetaMask } from "@/lib/client/wallet";
import { useEffect, useState } from "react";

export function WalletButton() {
  const { wallet, loading, signIn, signOut, error } = useSession();
  const [mm, setMm] = useState(true);
  useEffect(() => setMm(hasMetaMask()), []);
  if (loading) return <span className="text-sm text-black/50">…</span>;
  if (!mm)
    return (
      <a className="text-sm text-accent underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
        Install MetaMask
      </a>
    );
  return (
    <div className="flex items-center gap-2">
      {error && <span className="max-w-64 truncate text-xs text-bad" title={error}>{error}</span>}
      {wallet ? (
        <>
          <span className="mono rounded bg-black/5 px-2 py-1 text-xs">{short(wallet)}</span>
          <Button variant="ghost" onClick={signOut}>Sign out</Button>
        </>
      ) : (
        <Button onClick={signIn}>Sign in with MetaMask</Button>
      )}
    </div>
  );
}

export function RequireSession({ children }: { children: React.ReactNode }) {
  const { wallet, loading, signIn, mismatch } = useSession();
  if (loading) return null;
  if (!wallet)
    return (
      <div className="mx-auto mt-16 max-w-md rounded-lg border border-black/10 bg-white p-6 text-center">
        <p className="mb-4 text-sm text-black/70">
          Sign in with MetaMask on Ethereum Sepolia. You sign a login message (no gas); transactions get their own prompts.
        </p>
        <Button onClick={signIn}>Sign in with MetaMask</Button>
      </div>
    );
  return (
    <>
      {mismatch && (
        <div className="mb-4 rounded-md bg-warn/10 px-3 py-2 text-sm text-warn">
          MetaMask switched to a different account than the one you signed in with. Sign out and sign in again to use it.
        </div>
      )}
      {children}
    </>
  );
}
