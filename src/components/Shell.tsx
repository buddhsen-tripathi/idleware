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
  ChevronsUpDown,
  ChevronRight,
} from "lucide-react";
import { COSINE_THRESHOLD, EMBEDDING_DIMS, MODEL_DTYPE, MODEL_ID, MODEL_REVISION, LOCAL_CHAIN_ID, publicChainId } from "@/lib/config";
import { useSharing } from "./Sharing";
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
    <svg viewBox="0 0 32 32" className="size-6 fill-brand" aria-hidden="true">
      <path d="M0 22 6 10h6L6 22zM7 27 18 5h6L13 27zM20 22l6-12h6l-6 12z" />
    </svg>
  );
}

function Sidebar({ close }: { close?: () => void }) {
  const path = usePathname();
  const { wallet } = useSession();
  const { running, state } = useSharing();
  return (
    <div className="flex h-full flex-col overflow-y-auto bg-shell">
      <div className="flex h-16 shrink-0 items-center justify-between px-4">
        <Link href="/" onClick={close} className="flex items-center gap-2 text-[22px] font-bold tracking-[-0.055em]">
          <Mark />
          idleware
        </Link>
        {close && (
          <button aria-label="Close menu" onClick={close} className="icon-button">
            <X size={18} />
          </button>
        )}
      </div>
      <details className="mx-2 rounded-lg border border-line text-xs text-muted">
        <summary className="flex list-none items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-black/3 [&::-webkit-details-marker]:hidden">
          <span className="grid size-8 place-items-center rounded-md bg-ink text-white"><Box size={19} /></span>
          <span>
            <span className="block text-[13px] font-medium text-ink">{MODEL_ID.split("/").pop()}</span>
            {EMBEDDING_DIMS} dimensions
          </span>
          <ChevronsUpDown size={14} className="ml-auto" />
        </summary>
        <div className="space-y-1 border-t border-line px-2.5 py-2">
          <p className="mono" title={MODEL_REVISION}>{MODEL_REVISION.slice(0, 12)} · {MODEL_DTYPE}</p>
          <p>Mean pooling · L2 normalized</p>
          <p>Cosine threshold ≥ {COSINE_THRESHOLD}</p>
        </div>
      </details>
      <nav className="grow space-y-6 px-2 py-5">
        {sections.map(({ label, items }) => (
          <div key={label} className="space-y-1">
            <div className="mb-1.5 px-2 text-xs font-medium text-muted">{label}</div>
            {items.map(({ href, name, icon: Icon }) => {
              const active = path === href || (href === "/jobs" && path.startsWith("/requester/"));
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  onClick={close}
                  className={`flex items-center gap-2.5 rounded-md px-2 py-2 text-[13px] transition-colors ${active ? "bg-black/6 font-medium text-ink" : "text-neutral-600 hover:bg-black/4 hover:text-ink"}`}
                >
                  <Icon size={15} />
                  {name}
                  {href === "/provider" && running && (
                    <span className={`ml-auto text-xs ${state?.phase === "paused" ? "text-muted" : "text-good"}`}>
                      {state?.phase === "paused" ? "Paused" : state?.phase === "working" ? "Working" : "Sharing"}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      {wallet && <Credits key={wallet} />}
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
    <div className="flex min-h-dvh bg-shell md:p-2 md:pl-0">
      {wide && !hidden && (
        <aside className="sticky top-2 hidden h-[calc(100dvh-1rem)] w-58 shrink-0 md:block">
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
      <div className={`min-w-0 flex-1 bg-white md:rounded-lg md:border md:border-line ${hidden ? "md:ml-2" : "md:ml-1.5"}`}>
        <header className="flex h-14 items-center gap-2 border-b border-line px-3 md:h-12 md:border-0 md:pr-0">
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
          <div className="hidden items-center gap-2 text-[13px] font-medium sm:flex md:max-[54rem]:hidden">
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
          <div className="ml-auto flex items-center gap-3 md:relative md:-top-px md:-right-px md:h-12 md:gap-5 md:border-b md:border-line md:bg-shell md:pr-3 md:pl-2">
            <svg aria-hidden="true" viewBox="0 0 68 48" className="absolute top-0 -left-[68px] hidden h-12 w-[68px] md:block">
              <path fill="var(--color-shell)" d="M0 0H68V48C40 48 32 0 0 0Z" />
              <path fill="none" stroke="var(--color-line)" d="M0 .5C32 .5 40 47.5 68 47.5" />
            </svg>
            <span className="flex items-center gap-1.5 text-xs text-muted sm:text-[13px]">
              <svg width="12" height="18" viewBox="0 0 12 20" aria-hidden="true" fill="currentColor">
                <path d="m6 0 6 10-6 3.5L0 10zm0 15 6-3.5L6 20l-6-8.5z" />
                <path fill="#fff" opacity=".45" d="M6 0v13.5L0 10zm0 15v5l-6-8.5z" />
              </svg>
              {publicChainId() === LOCAL_CHAIN_ID ? "Hardhat" : "Sepolia"}
            </span>
            <WalletButton />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1056px] space-y-6 px-4 py-6 sm:px-8 md:pt-9 lg:px-10 lg:pb-14">
          {error && <Notice tone="bad">{error}</Notice>}
          {mismatch && <Notice tone="warn">Account changed in MetaMask. Sign out and reconnect to switch wallets.</Notice>}
          {children}
        </main>
      </div>
    </div>
  );
}
