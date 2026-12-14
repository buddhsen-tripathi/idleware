"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { api } from "@/lib/client/api";
import { errorMessage, escrowAt, hasMetaMask, signIn as walletSignIn } from "@/lib/client/wallet";

interface SessionState {
  escrow: ReturnType<typeof escrowAt> | null;
  canSetup: boolean;
  refreshEscrow: () => Promise<void>;
  wallet: string | null;
  loading: boolean;
  error: string | null;
  mismatch: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);

  const [address, setAddress] = useState<Address | null>(null);
  const [canSetup, setCanSetup] = useState(false);
  const escrow = useMemo(() => (address ? escrowAt(address) : null), [address]);

  const refreshEscrow = useCallback(async (initial = false) => {
    const r = await api<{ wallet: string | null; escrow: Address | null; canSetup: boolean }>("/api/auth/me");
    if (initial) setWallet(r.wallet);
    setAddress(r.escrow);
    setCanSetup(r.canSetup);
  }, []);

  useEffect(() => {
    refreshEscrow(true)
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, [refreshEscrow]);

  // Pick up setup completed in a separate tab without losing a draft.
  useEffect(() => {
    if (loading || address) return;
    const refresh = () => {
      refreshEscrow().catch(() => {});
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [address, loading, refreshEscrow]);

  useEffect(() => {
    if (!hasMetaMask()) return;
    const eth = window.ethereum!;
    eth.request({ method: "eth_accounts" }).then((a) => setActive(((a as string[])[0] ?? null)?.toLowerCase() ?? null));
    const onAccounts = (a: unknown) => setActive(((a as string[])[0] ?? null)?.toLowerCase() ?? null);
    eth.on?.("accountsChanged", onAccounts as never);
    return () => eth.removeListener?.("accountsChanged", onAccounts as never);
  }, []);

  const signIn = useCallback(async () => {
    setError(null);
    try {
      const w = await walletSignIn();
      setWallet(w);
      setActive(w);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  const signOut = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" });
    setWallet(null);
  }, []);

  const mismatch = !!wallet && !!active && wallet !== active;
  return (
    <Ctx.Provider value={{ wallet, escrow, canSetup, refreshEscrow, loading, error, mismatch, signIn, signOut }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSession(): SessionState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}
