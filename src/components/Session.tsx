"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/client/api";
import { errorMessage, hasMetaMask, signIn as walletSignIn } from "@/lib/client/wallet";

interface SessionState {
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

  useEffect(() => {
    api<{ wallet: string | null }>("/api/auth/me")
      .then((r) => setWallet(r.wallet))
      .finally(() => setLoading(false));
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
  return <Ctx.Provider value={{ wallet, loading, error, mismatch, signIn, signOut }}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}
