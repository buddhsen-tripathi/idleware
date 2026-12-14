"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, LogOut, Wallet } from "lucide-react";
import { hasMetaMask } from "@/lib/client/wallet";
import { useSession } from "./Session";
import { Button, short } from "./ui";

export function WalletButton() {
  const { wallet, loading, signIn, signOut } = useSession();
  const [installed, setInstalled] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setInstalled(hasMetaMask()), []);
  if (loading) return <span className="h-8 w-32 rounded-lg bg-surface" />;
  if (wallet)
    return (
      <div className="flex items-center gap-1">
        <span className="mono flex items-center gap-2 rounded-lg border border-line px-2.5 py-2 text-xs" title={wallet}>
          <Wallet size={15} />
          {short(wallet)}
        </span>
        <button aria-label="Sign out" title="Sign out" className="icon-button" onClick={signOut}>
          <LogOut size={16} />
        </button>
      </div>
    );
  if (!installed)
    return (
      <a
        className="inline-flex items-center gap-2 rounded-lg bg-ink px-3 py-2 text-[13px] font-medium text-white hover:bg-zinc-700"
        href="https://metamask.io/download/"
        target="_blank"
        rel="noreferrer"
      >
        Install MetaMask <ArrowUpRight size={15} />
      </a>
    );
  return (
    <Button
      busy={busy}
      title="Sign in with MetaMask"
      onClick={async () => {
        setBusy(true);
        try {
          await signIn();
        } finally {
          setBusy(false);
        }
      }}
    >
      {!busy && <Wallet size={16} />} {busy ? "Connecting…" : "Connect wallet"}
    </Button>
  );
}

export function RequireSession({ children, title }: { children: React.ReactNode; title: string }) {
  const { wallet, loading } = useSession();
  if (loading) return null;
  if (!wallet)
    return (
      <div className="mx-auto flex min-h-[50vh] max-w-xs flex-col items-center justify-center gap-3 text-center">
        <Wallet size={28} className="text-muted" />
        <h1>{title}</h1>
        <p className="text-muted">Connect your MetaMask wallet to continue. Signing in costs no gas.</p>
      </div>
    );
  return children;
}
