"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ChartNoAxesColumn,
  CirclePlus,
  Cpu,
  Layers,
  Menu,
  PanelLeft,
  X,
  Box,
  ChevronUp,
  ChevronRight,
} from "lucide-react";
import { COSINE_THRESHOLD, MODEL_ID, MODEL_REVISION, LOCAL_CHAIN_ID, publicChainId } from "@/lib/config";
import { useSession } from "./Session";
import { WalletButton } from "./WalletButton";
import { Credits } from "./Credits";
import { Notice } from "./ui";

const sections = [
  {
    label: "Workspace",
    items: [
      { href: "/requester", name: "New job", icon: CirclePlus },
      { href: "/jobs", name: "My jobs", icon: Layers },
      { href: "/provider", name: "Provider", icon: Cpu },
    ],
  },
  {
    label: "Tools",
    items: [
      { href: "/calibrate", name: "Calibrate", icon: Activity },
      { href: "/eval", name: "Evaluate", icon: ChartNoAxesColumn },
    ],
  },
];

function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="size-7 fill-accent" aria-hidden="true">
      <path d="M0 22 6 10h6L6 22zM7 27 18 5h6L13 27zM20 22l6-12h6l-6 12z" />
    </svg>
  );
}

function Sidebar({ close }: { close?: () => void }) {
  const path = usePathname();
  const { wallet } = useSession();
  return (
    <div className="flex h-full flex-col overflow-y-auto border-r border-line bg-[#fafafa]">
      <div className="flex h-16 shrink-0 items-center justify-between px-5">
        <Link href="/" onClick={close} className="flex items-center gap-2 text-[21px] font-semibold tracking-[-0.055em]">
          <Mark />
          idleware
        </Link>
        {close && (
          <button aria-label="Close menu" onClick={close} className="icon-button">
            <X size={18} />
          </button>
        )}
      </div>
      <nav className="grow space-y-7 px-3 py-5">
        {sections.map(({ label, items }) => (
          <div key={label} className="space-y-1">
            <div className="mb-2 px-3 text-xs font-medium text-muted">{label}</div>
            {items.map(({ href, name, icon: Icon }) => {
              const active = path === href || (href === "/jobs" && path.startsWith("/requester/"));
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  onClick={close}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors ${active ? "bg-[#ececf0] font-medium text-ink" : "text-zinc-600 hover:bg-black/4 hover:text-ink"}`}
                >
                  <Icon size={17} />
                  {name}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      {wallet && <Credits key={wallet} />}
      <details className="group border-t border-line p-3 text-[13px] text-muted">
        <summary className="flex list-none items-center gap-2.5 rounded-md p-2 hover:bg-black/4 [&::-webkit-details-marker]:hidden">
          <Box size={16} /> Model details <ChevronUp size={14} className="ml-auto group-open:rotate-180" />
        </summary>
        <div className="space-y-1 px-2 py-2 text-xs">
          <p className="font-medium text-ink">{MODEL_ID}</p>
          <p className="mono" title={MODEL_REVISION}>
            {MODEL_REVISION.slice(0, 12)} · fp32
          </p>
          <p>Mean pooling · L2 normalized</p>
          <p>Cosine threshold ≥ {COSINE_THRESHOLD}</p>
        </div>
      </details>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  const [wide, setWide] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);
  const path = usePathname();
  const { error, mismatch } = useSession();
  useEffect(() => {
    menu.current?.close();
  }, [path]);
  useEffect(() => {
    const desktop = matchMedia("(min-width: 48rem)");
    function resize() {
      setWide(desktop.matches);
      if (desktop.matches) menu.current?.close();
    }
    resize();
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);
  return (
    <div className="flex min-h-dvh">
      {wide && !hidden && (
        <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 md:block">
          <Sidebar />
        </aside>
      )}
      <dialog
        ref={menu}
        onClose={() => setMenuOpen(false)}
        aria-label="Navigation"
        className="m-0 h-dvh max-h-none w-64"
        onClick={(e) => {
          if (e.target === menu.current) menu.current.close();
        }}
      >
        {menuOpen && <Sidebar close={() => menu.current?.close()} />}
      </dialog>
      <div className="min-w-0 flex-1">
        <header className="flex h-15 items-center gap-2 border-b border-line px-3 sm:px-6">
          <button
            aria-label="Open menu"
            className="icon-button md:hidden"
            onClick={() => {
              setMenuOpen(true);
              menu.current?.showModal();
            }}
          >
            <Menu size={18} />
          </button>
          <button
            aria-label={hidden ? "Show sidebar" : "Hide sidebar"}
            className="icon-button hidden md:inline-flex"
            onClick={() => setHidden(!hidden)}
          >
            <PanelLeft size={17} />
          </button>
          <Link href="/" aria-label="Idleware" className="hidden min-[360px]:block md:hidden">
            <Mark />
          </Link>
          <span className="mx-1 hidden h-4 border-l border-line sm:block" />
          <div className="hidden items-center gap-2 text-[13px] font-medium sm:flex">
            {path.startsWith("/requester/") ? (
              <>
                <Link href="/jobs" className="text-muted hover:text-ink">
                  My jobs
                </Link>
                <ChevronRight size={14} />
                {path.split("/").pop()?.slice(0, 8)}
              </>
            ) : path === "/provider" ? (
              "Provider"
            ) : path === "/eval" || path === "/calibrate" ? (
              "Tools"
            ) : (
              "Requester"
            )}
          </div>
          <span className="ml-auto mr-1 flex items-center gap-1.5 text-xs text-muted sm:mr-3 sm:text-[13px]">
            <svg width="12" height="18" viewBox="0 0 12 20" aria-hidden="true" fill="currentColor">
              <path d="m6 0 6 10-6 3.5L0 10zm0 15 6-3.5L6 20l-6-8.5z" />
              <path fill="#fff" opacity=".45" d="M6 0v13.5L0 10zm0 15v5l-6-8.5z" />
            </svg>
            {publicChainId() === LOCAL_CHAIN_ID ? "Hardhat" : "Sepolia"}
          </span>
          <WalletButton />
        </header>
        <main className="mx-auto w-full max-w-[900px] space-y-5 px-5 py-7 sm:px-10 sm:py-10">
          {error && <Notice tone="bad">{error}</Notice>}
          {mismatch && <Notice tone="warn">Account changed in MetaMask. Sign out and reconnect to switch wallets.</Notice>}
          {children}
        </main>
      </div>
    </div>
  );
}
