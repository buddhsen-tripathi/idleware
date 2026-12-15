"use client";
import { ArrowRight, Check, SlidersHorizontal, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { parseEther, type Address, type Hex } from "viem";
import { Passages } from "@/components/Passages";
import { useSession } from "@/components/Session";
import { Button, Notice, short } from "@/components/ui";
import { ApiError, api } from "@/lib/client/api";
import { confirmFunding } from "@/lib/client/jobs";
import { errorMessage } from "@/lib/client/wallet";
import { DEADLINE_MINUTES, UNIT_PRICE_WEI, formatEth } from "@/lib/config";
import type { FlaggedRow } from "@/lib/input";
import { ProviderPicker, useProviderSelection } from "./ProviderPicker";

interface Draft {
  escrow: Address;
  id: string;
  chainJobId: Hex;
  manifestHash: Hex;
  quoteWei: string;
  unitPriceWei: string;
  rowCount: number;
  providers: string[];
  durationSeconds: number;
}

export default function RequesterPage() {
  const router = useRouter();
  const { wallet, mismatch, escrow, canSetup } = useSession();
  const review = useRef<HTMLDialogElement>(null);
  const [reviewing, setReviewing] = useState(false);
  const [ack, setAck] = useState(false);
  const [rows, setRows] = useState<FlaggedRow[]>([]);
  const [valid, setValid] = useState(false);
  const selection = useProviderSelection(reviewing);
  const { compute, selected } = selection;
  const [limitEth, setLimitEth] = useState("0.001");
  const [deadline, setDeadline] = useState<number>(20);
  const [label, setLabel] = useState("");
  const [riskAck, setRiskAck] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const quoteWei = BigInt(rows.length) * UNIT_PRICE_WEI;
  let limitWei: bigint | null = null;
  try {
    limitWei = parseEther(limitEth || "0");
  } catch {
    limitWei = null;
  }
  const overLimit = limitWei !== null && quoteWei > limitWei;
  const ready =
    wallet &&
    escrow &&
    !mismatch &&
    valid &&
    selection.available &&
    limitWei !== null &&
    !overLimit;

  const submit = async () => {
    if (!wallet || !escrow || !ready || !ack || !riskAck || limitWei === null) return;
    setBusy(true);
    setError(null);
    let draft: Draft | null = null;
    try {
      setStatus("Checking passages…");
      draft = await api<Draft>("/api/jobs", {
        body: {
          rows: rows.map((r) => ({ id: r.id, text: r.text, title: r.title })),
          compute,
          providers: selected,
          deadlineMinutes: deadline,
          spendingLimitWei: limitWei.toString(),
          label: label || undefined,
        },
      });
      if (draft.escrow.toLowerCase() !== escrow.address.toLowerCase())
        throw new Error("Escrow changed. Reload before funding.");
      setStatus(`Confirm ${formatEth(BigInt(draft.quoteWei))} test ETH in MetaMask…`);
      const txHash = await escrow.fundJob(wallet as Address, {
        jobId: draft.chainJobId,
        providers: draft.providers as Address[],
        rowCount: draft.rowCount,
        unitPrice: BigInt(draft.unitPriceWei),
        manifestHash: draft.manifestHash,
        durationSeconds: draft.durationSeconds,
      });
      setStatus("Verifying deposit…");
      await confirmFunding(draft.id, txHash);
      review.current?.close();
      router.push(`/requester/${draft.id}`);
    } catch (err) {
      const msg = errorMessage(err);
      setError(draft ? `${msg} Draft saved. Open My jobs to retry.` : msg);
      setStatus(null);
      if (draft) review.current?.close();
      if (err instanceof ApiError && err.code === "flagged_rows") {
        const problems = (err.details as { problems?: { position: number; flag: string }[] })?.problems ?? [];
        setValid(false);
        setError(`Check rows ${problems.map((p) => p.position + 1).join(", ")} and reload your input.`);
        review.current?.close();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1>New job</h1>
        <p className="mt-1 text-[15px] text-muted">Build a searchable index from public text.</p>
      </div>
      <div className="grid items-start gap-7 min-[70rem]:grid-cols-[minmax(0,1fr)_310px] xl:gap-10">
        <div className="min-w-0 space-y-6">
          <Passages
            onChange={(input, ok) => {
              setRows(input);
              setValid(ok);
              setError(null);
            }}
          />

          <ProviderPicker selection={selection} />
        </div>
        <section aria-labelledby="settings-heading" className="panel space-y-5 p-4 sm:p-5">
          <h2 id="settings-heading" className="flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-muted" /> Job settings
          </h2>
          <div className="grid gap-4 sm:max-[70rem]:grid-cols-2">
            <label className="min-w-0">
              <span className="mb-2 block text-[13px] font-medium">Spending limit</span>
              <span className="relative block">
                <input
                  className="field pr-20 tabular-nums"
                  inputMode="decimal"
                  value={limitEth}
                  onChange={(e) => setLimitEth(e.target.value)}
                />
                <span className="pointer-events-none absolute top-2.5 right-3 text-xs text-muted">test ETH</span>
              </span>
            </label>
            <div>
              <div className="mb-2 text-[13px] font-medium">Deadline</div>
              <div className="segments w-full" role="group" aria-label="Deadline">
                {DEADLINE_MINUTES.map((m) => (
                  <button key={m} aria-pressed={deadline === m} onClick={() => setDeadline(m)}>
                    {m} min
                  </button>
                ))}
              </div>
            </div>
            <label className="min-w-0">
              <span className="mb-2 block text-[13px] font-medium">
                Run label <span className="font-normal text-muted">(optional)</span>
              </span>
              <input
                className="field"
                maxLength={60}
                placeholder="e.g. remote-gpu"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
          </div>
          {limitWei === null && <Notice tone="bad">Enter a valid ETH amount.</Notice>}
          {overLimit && <Notice tone="bad">Deposit exceeds your limit. Remove passages or raise the limit.</Notice>}
          <div className="space-y-3 border-t border-line pt-4">
            <div aria-live="polite" aria-atomic="true">
              <div className="flex items-center justify-between gap-2 text-[13px] font-medium">
                Deposit <span className="tabular-nums">{formatEth(quoteWei)} test ETH</span>
              </div>
              <p className="mt-1 text-xs text-muted">{formatEth(UNIT_PRICE_WEI)} test ETH per passage + gas</p>
            </div>
            {wallet && !escrow ? (
              canSetup ? (
                <a
                  className="block rounded-lg text-center bg-ink px-3.5 py-2 text-[13px] font-medium text-white hover:bg-zinc-700"
                  href="/setup"
                  target="_blank"
                  rel="noreferrer"
                >
                  Set up escrow ↗
                </a>
              ) : (
                <span className="text-[13px] text-muted">Funding is unavailable until escrow is set up.</span>
              )
            ) : (
              <Button
                className="w-full"
                disabled={!ready || busy}
                onClick={() => {
                  setError(null);
                  setAck(false);
                  setRiskAck(false);
                  setReviewing(true);
                  review.current?.showModal();
                }}
              >
                Review job <ArrowRight size={15} />
              </Button>
            )}
          </div>
          {error && !reviewing && <Notice tone="bad">{error}</Notice>}
        </section>
      </div>

      <dialog
        ref={review}
        onClose={() => setReviewing(false)}
        aria-labelledby="review-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        className="w-[min(460px,92vw)] space-y-4 rounded-2xl p-6 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 id="review-title" className="text-xl">
            Review job
          </h2>
          <button className="icon-button" aria-label="Close" disabled={busy} onClick={() => review.current?.close()}>
            <X size={17} />
          </button>
        </div>
        <div className="space-y-1 rounded-lg bg-surface p-3">
          <p className="font-medium">
            {rows.length} passages · {deadline} min · {formatEth(quoteWei)} test ETH + gas
          </p>
          <p className="mono text-xs">{selected.map(short).join(" · ")}</p>
          <p className="text-[13px] text-muted">Funding locks providers and starts the clock.</p>
        </div>
        <label className="flex cursor-pointer items-start gap-2.5">
          <input type="checkbox" className="mt-1" checked={ack} disabled={busy} onChange={(e) => setAck(e.target.checked)} />
          <span>
            My text is public. The server deletes it and its vectors 24 hours after closure. Providers may keep copies.
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            className="mt-1"
            checked={riskAck}
            disabled={busy}
            onChange={(e) => setRiskAck(e.target.checked)}
          />
          <span>
            I’ll report accurate counts and settle on time. Unused funds return as credit. After expiry, anyone can close the
            job. I get a full refund and providers get nothing.
          </span>
        </label>
        {!ready && !busy && <Notice tone="warn">Availability changed. Close this window to review providers.</Notice>}
        {error && <Notice tone="bad">{error}</Notice>}
        {status && (
          <p role="status" className="text-muted">
            {status}
          </p>
        )}
        <Button className="w-full" disabled={!ready || !riskAck || !ack} busy={busy} onClick={submit}>
          Fund {formatEth(quoteWei)} test ETH <Check size={15} />
        </Button>
      </dialog>
    </div>
  );
}
