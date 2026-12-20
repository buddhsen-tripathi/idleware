"use client";
import { CheckCircle2, Timer } from "lucide-react";
import { use, useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import { RequireSession } from "@/components/WalletButton";
import { WalletLabel } from "@/components/WalletLabel";
import { useSession } from "@/components/Session";
import { Badge, Button, Card, Notice, ProgressBar, Stat, ms, short } from "@/components/ui";
import { api } from "@/lib/client/api";
import { confirmFunding, confirmTx } from "@/lib/client/jobs";
import { errorMessage } from "@/lib/client/wallet";
import { explorerTx, formatEth } from "@/lib/config";
import type { JobView } from "@/lib/server/job-queries";
import { OutputPanel } from "./OutputPanel";
import { useJob } from "./useJob";
import { SpotChecks } from "./SpotChecks";

export default function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <RequireSession title="Job details">
      <JobDashboard key={id} id={id} />
    </RequireSession>
  );
}

function TxLink({ hash, label }: { hash: string | null; label: string }) {
  if (!hash) return null;
  const url = explorerTx(hash);
  return (
    <div className="text-xs">
      {label}{" "}
      {url ? (
        <a className="mono text-accent underline" href={url} target="_blank" rel="noreferrer">
          {short(hash)}
        </a>
      ) : (
        <span className="mono">{short(hash)}</span>
      )}
    </div>
  );
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function JobDashboard({ id }: { id: string }) {
  const { wallet, escrow } = useSession();
  const { job, loadError, refresh } = useJob(id);
  const [action, setAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const now = useNow(!!job && !job.expired && (job.status === "funded" || job.status === "settling"));

  if (!escrow) return <Notice tone="warn">Escrow is unavailable. Restore the original contract configuration to access this job.</Notice>;
  if (loadError && !job) return <Notice tone="bad">{loadError} <button className="underline" onClick={() => refresh()}>Retry</button></Notice>;
  if (!job) return <p className="text-sm text-black/50">Loading…</p>;

  const remaining = job.deadlineAt ? Math.max(0, job.deadlineAt - now) : null;
  const unfinished = job.counts.pending + job.counts.leased + job.counts.review;
  const unit = BigInt(job.unitPriceWei);

  const fundDraft = async (existingTx?: string) => {
    if (!wallet) return;
    setActionError(null);
    try {
      let tx = existingTx as Hex | undefined;
      if (!tx) {
        setAction("Confirm the deposit in MetaMask…");
        tx = await escrow.fundJob(wallet as Address, {
          jobId: job.chainJobId,
          providers: job.providers.map((p) => p.wallet) as Address[],
          rowCount: job.rowCount,
          unitPrice: unit,
          manifestHash: job.manifestHash,
          durationSeconds: job.deadlineMinutes * 60,
        });
      }
      setAction("Verifying the funding event…");
      await confirmFunding(job.id, tx);
      await refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setAction(null);
    }
  };

  const settle = async () => {
    if (!wallet) return;
    // The server checks submitted batches before it freezes the job.
    const unsubmitted = job.counts.pending + job.counts.leased;
    if (
      unsubmitted > 0 &&
      !confirm(
        `${unsubmitted} rows are not finished yet and will not be paid. Settling stops all work on this job. Continue?`,
      )
    )
      return;
    setActionError(null);
    try {
      setAction("Freezing the job and building the receipt…");
      const r = await api<{ counts: number[]; receiptHash: Hex }>(`/api/jobs/${job.id}/receipt`, { method: "POST" });
      setAction(`Approve counts [${r.counts.join(", ")}] in MetaMask…`);
      const tx = await escrow.settle(wallet as Address, job.chainJobId, r.counts, r.receiptHash);
      setAction("Recording settlement…");
      await confirmTx(`/api/jobs/${job.id}/settle`, tx);
      await refresh();
    } catch (err) {
      const latest = await refresh();
      if (latest?.status !== "settled" && latest?.status !== "refunded") setActionError(errorMessage(err));
    } finally {
      setAction(null);
    }
  };

  const refund = async () => {
    if (!wallet) return;
    setActionError(null);
    try {
      setAction("Confirm the refund in MetaMask…");
      const tx = await escrow.refundExpired(wallet as Address, job.chainJobId);
      setAction("Recording refund…");
      await confirmTx(`/api/jobs/${job.id}/refund`, tx);
      await refresh();
    } catch (err) {
      const latest = await refresh();
      if (latest?.status !== "settled" && latest?.status !== "refunded") setActionError(errorMessage(err));
    } finally {
      setAction(null);
    }
  };

  const statusTone = job.status === "settled" ? "good" : job.status === "refunded" ? "warn" : job.expired ? "bad" : "accent";
  const statusText = (job.status === "funded" || job.status === "settling") && job.expired ? "expired" : job.status;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="wrap-anywhere">{job.label || `Job ${job.id.slice(0, 8)}`}</h1>
        <Badge tone={statusTone}>{statusText}</Badge>
        <Badge>{job.compute === "auto" ? "Auto" : `${job.compute.toUpperCase()} only`}</Badge>
        {remaining !== null && job.status !== "settled" && job.status !== "refunded" && (
          <span
            className={`mono ml-auto flex items-center gap-2 rounded px-2 py-1 text-sm ${remaining < 60_000 ? "bg-bad/10 text-bad" : "bg-black/5"}`}
          >
            <Timer size={15} aria-label="Time left" />
            {Math.floor(remaining / 60_000)}:{String(Math.floor((remaining % 60_000) / 1000)).padStart(2, "0")}
          </span>
        )}
      </div>

      {job.waitingFor && <Notice tone="warn">Waiting for {job.waitingFor}. Work resumes automatically.</Notice>}
      {loadError && <Notice tone="warn">{loadError} <button className="underline" onClick={() => refresh()}>Retry</button></Notice>}
      {actionError && job.status !== "settled" && job.status !== "refunded" && <Notice tone="bad">{actionError}</Notice>}
      {action && <Notice tone="accent">{action}</Notice>}

      {job.status === "draft" && <DraftPanel job={job} busy={!!action} onFund={fundDraft} />}

      {job.status !== "draft" && (
        <>
          {job.complete && !job.counts.failed ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
              <span className="flex items-center gap-1.5 font-medium text-good">
                <CheckCircle2 size={16} />
                {job.counts.accepted}/{job.rowCount} accepted
              </span>
              {job.completedAt && job.fundedAt && <span>{ms(job.completedAt - job.fundedAt)}</span>}
              {job.retries > 0 && <span>Retries {job.retries}</span>}
              {job.lateRejections > 0 && <span>{job.lateRejections} late results rejected</span>}
            </div>
          ) : (
            <Card
              title="Progress"
              right={<span className="text-[13px] tabular-nums text-muted">{Math.floor((job.counts.accepted / job.rowCount) * 100)}% accepted</span>}
            >
              <ProgressBar
                total={job.rowCount}
                parts={[
                  { label: "accepted", value: job.counts.accepted, className: "bg-good" },
                  { label: "in review", value: job.counts.review, className: "bg-accent/60" },
                  { label: "computing", value: job.counts.leased, className: "bg-accent/30" },
                  { label: "failed", value: job.counts.failed, className: "bg-bad" },
                ]}
              />
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <Stat label="Accepted" value={`${job.counts.accepted}/${job.rowCount}`} />
                <Stat label="Pending" value={job.counts.pending} />
                <Stat label="Active / review" value={`${job.counts.leased} / ${job.counts.review}`} />
                <Stat label="Failed" value={job.counts.failed} />
                <Stat
                  label="Retries"
                  value={job.retries}
                  hint={job.lateRejections ? `${job.lateRejections} late results rejected` : undefined}
                />
                <Stat
                  label="Elapsed"
                  value={ms((job.completedAt ?? job.settledAt ?? job.refundedAt ?? now) - (job.fundedAt ?? now))}
                />
              </div>
            </Card>
          )}
          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Providers">
              <ul className="space-y-3 text-sm">
                {job.providers.map((p, i) => (
                  <li key={p.wallet} className="flex flex-wrap items-center gap-2">
                    <WalletLabel address={p.wallet} />
                    <Badge tone={p.backend === "gpu" ? "accent" : "neutral"}>{p.backend.toUpperCase()}</Badge>
                    <Badge tone={p.ready ? "good" : "neutral"}>{p.ready ? "online" : "offline"}</Badge>
                    <span className="w-full text-[13px] text-muted">
                      {p.accepted} accepted · {formatEth(BigInt(p.accepted) * unit)} test ETH
                      {job.settleCounts && <> · settled {job.settleCounts[i]}</>}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>

            <Card
              title="Escrow"
              right={(job.status === "settling" || (job.status === "funded" && job.expired)) && (
                <button className="text-xs text-accent hover:underline" disabled={!!action} onClick={() => refresh()}>
                  Check status
                </button>
              )}
            >
              {job.syncPending && <Notice tone="warn">Couldn’t verify the on-chain status. Check again before retrying.</Notice>}
              <div className="space-y-1 text-sm">
                <div>
                  Deposit <span className="mono">{formatEth(BigInt(job.quoteWei))}</span> test ETH ({job.rowCount} ×{" "}
                  {formatEth(unit)})
                </div>
                <TxLink hash={job.fundTx} label="Funding" />
                <TxLink hash={job.settleTx} label="Settlement" />
                <TxLink hash={job.refundTx} label="Refund" />
                {job.status === "settled" && job.settleCounts && (
                  <div className="text-xs text-black/65">
                    Paid {formatEth(BigInt(job.settleCounts.reduce((a, b) => a + b, 0)) * unit)} · Returned{" "}
                    {formatEth(BigInt(job.quoteWei) - BigInt(job.settleCounts.reduce((a, b) => a + b, 0)) * unit)} test ETH
                    as credit.
                  </div>
                )}
                {job.purgeAt && (job.settledAt || job.refundedAt || job.expired) && (
                  <div className="text-xs text-muted">
                    {job.purged
                      ? "Server copies of text and vectors were deleted."
                      : `Server copies expire ${new Date(job.purgeAt).toLocaleString()}.`}
                  </div>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {(job.status === "funded" || job.status === "settling") && !job.expired && (
                  <Button disabled={job.syncPending} busy={!!action} onClick={settle}>
                    {job.status === "settling"
                      ? "Finish settlement"
                      : unfinished
                        ? `Settle now (${job.counts.accepted} accepted)`
                        : "Approve and settle"}
                  </Button>
                )}
                {(job.status === "funded" || job.status === "settling") && job.expired && (
                  <Button variant="secondary" disabled={job.syncPending} busy={!!action} onClick={refund}>
                    Refund deposit
                  </Button>
                )}
              </div>
              {job.status === "settling" && !job.expired && (
                <p className="mt-2 text-xs text-muted">
                  Work is frozen. Check MetaMask for a pending transaction before retrying.
                </p>
              )}
            </Card>
          </div>

          {job.counts.accepted > 0 && !job.purged && <OutputPanel job={job} />}

          <SpotChecks job={job} />
        </>
      )}
    </div>
  );
}

function DraftPanel({ job, busy, onFund }: { job: JobView; busy: boolean; onFund: (tx?: string) => void }) {
  const [tx, setTx] = useState("");
  return (
    <Card title="Fund draft">
      <p className="mb-3 text-sm">
        Deposit <span className="mono">{formatEth(BigInt(job.quoteWei))}</span> test ETH for {job.rowCount} texts with
        providers {job.providers.map((p) => short(p.wallet)).join(" and ")}. Manifest{" "}
        <span className="mono">{short(job.manifestHash)}</span>.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button busy={busy} onClick={() => onFund()}>
          Fund in MetaMask
        </Button>
        <input
          className="field mono sm:max-w-xs"
          aria-label="Funding transaction hash"
          placeholder="Funding transaction hash"
          value={tx}
          onChange={(e) => setTx(e.target.value.trim())}
        />
        <Button variant="secondary" disabled={!/^0x[0-9a-fA-F]{64}$/.test(tx)} busy={busy} onClick={() => onFund(tx)}>
          Verify transaction
        </Button>
      </div>
    </Card>
  );
}
