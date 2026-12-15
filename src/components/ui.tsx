"use client";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export function Card({
  title,
  children,
  right,
  className = "",
}: {
  title?: ReactNode;
  children: ReactNode;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel p-4 sm:p-5 ${className}`}>
      {(title || right) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && <h2>{title}</h2>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

type Variant = "primary" | "secondary" | "danger" | "ghost";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-ink text-white shadow-xs hover:bg-neutral-700",
  secondary: "border border-line bg-white shadow-xs hover:bg-surface",
  danger: "bg-bad text-white hover:bg-bad/90",
  ghost: "hover:bg-black/5",
};

export function Button({
  variant = "primary",
  busy,
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || busy}
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-[background-color,transform] enabled:active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-45 ${VARIANTS[variant]} ${className}`}
    >
      {busy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {children}
    </button>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 py-1">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-medium tracking-tight tabular-nums">{value}</div>
      {hint && <div className="text-xs text-muted">{hint}</div>}
    </div>
  );
}

type Tone = "neutral" | "good" | "warn" | "bad" | "accent";
const TONES: Record<Tone, string> = {
  neutral: "bg-black/5 text-black/70",
  good: "bg-good/10 text-good",
  warn: "bg-warn/10 text-warn",
  bad: "bg-bad/10 text-bad",
  accent: "bg-accent/10 text-accent",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center max-w-full rounded-md px-2 py-0.5 text-xs wrap-anywhere font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

export function Notice({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={`wrap-anywhere rounded-lg px-3 py-2.5 text-[13px] ${TONES[tone]}`}
    >
      {children}
    </div>
  );
}

export function ProgressBar({
  parts,
  total,
}: {
  parts: { value: number; className: string; label: string }[];
  total: number;
}) {
  return (
    <div
      className="meter flex h-5 w-full overflow-hidden rounded-sm bg-stone-200"
      role="img"
      aria-label={parts.map((p) => `${p.label} ${p.value}`).join(", ")}
    >
      {parts.map((p) => (
        <div
          key={p.label}
          className={p.className}
          style={{ width: `${total ? (100 * p.value) / total : 0}%` }}
          title={`${p.label}: ${p.value}`}
        />
      ))}
    </div>
  );
}

export function short(addr: string | null | undefined) {
  return addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "";
}

export function ms(n: number | null | undefined) {
  if (n === null || n === undefined) return "–";
  return n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`;
}
