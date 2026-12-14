"use client";
import { CheckCircle2, Download, Search, Timer } from "lucide-react";
import { use, useCallback, useEffect, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { RequireSession } from "@/components/WalletButton";
import { useSession } from "@/components/Session";
import { Badge, Button, Card, Notice, ProgressBar, Stat, ms, short } from "@/components/ui";
import { ApiError, api } from "@/lib/client/api";
import { cpuEmbedder } from "@/lib/client/embedder";
import { confirmFunding, confirmTx } from "@/lib/client/jobs";
import {
  downloadJson,
  embedAll,
  loadEvalQueries,
  runEvalQueries,
  search,
  type IndexedRow,
  type QueryResult,
  type SearchHit,
} from "@/lib/client/search";
import { errorMessage } from "@/lib/client/wallet";
import { BATCH_SIZE, COSINE_THRESHOLD, JOB_POLL_MS, explorerTx, formatEth } from "@/lib/config";
import { cosine } from "@/lib/vectors";

interface JobView {
  id: string;
  chainJobId: Hex;
  status: "draft" | "funded" | "settling" | "settled" | "refunded";
  expired: boolean;
  complete: boolean;
  compute: string;
  label: string | null;
  rowCount: number;
  unitPriceWei: string;
  quoteWei: string;
  deadlineMinutes: number;
  manifestHash: Hex;
  createdAt: number;
  fundedAt: number | null;
  deadlineAt: number | null;
  firstLeaseAt: number | null;
  completedAt: number | null;
  fundTx: string | null;
  settleTx: string | null;
  settledAt: number | null;
  settleCounts: number[] | null;
  receiptHash: string | null;
  refundTx: string | null;
  refundedAt: number | null;
  purgeAt: number | null;
  purged: boolean;
  counts: { pending: number; leased: number; review: number; accepted: number; failed: number };
  retries: number;
  lateRejections: number;
  pendingReviews: number;
  quarantined: number;
  waitingFor: string | null;
  providers: { wallet: string; backend: string; warmRate: number; coldStartMs: number; ready: boolean; accepted: number }[];
}

interface ReviewBatch {
  leaseId: string;
  provider: string;
  backend: string;
  rows: { rowId: string; text: string; vector: number[] }[];
}

interface CheckLog {
  leaseId: string;
  provider: string;
  backend: string;
  rowId: string;
  cosine: number;
  verdict: string;
  at: number;
}

interface OutputRow extends IndexedRow {
  position: number;
  status: string;
  provider?: string | null;
  backend?: string | null;
}

export default function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <RequireSession title="Job details">
      <JobDashboard id={id} />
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

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function JobDashboard({ id }: { id: string }) {
  const { wallet, escrow } = useSession();
  const [job, setJob] = useState<JobView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checks, setChecks] = useState<CheckLog[]>([]);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [action, setAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const reviewing = useRef(false);
  const now = useNow();

  const refresh = useCallback(async () => {
    try {
      setJob(await api<JobView>(`/api/jobs/${id}`));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [id]);

  // Poll once per second while the job is live.
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, JOB_POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // Spot check: for each batch awaiting review, recompute one random row on CPU.
  const pendingReviews = job?.pendingReviews ?? 0;
  const live = job?.status === "funded" && !job.expired;
  useEffect(() => {
    if (!live || pendingReviews === 0 || reviewing.current) return;
    reviewing.current = true;
    (async () => {
      try {
        const { batches } = await api<{ batches: ReviewBatch[] }>(`/api/jobs/${id}/reviews`);
        if (!batches.length) return;
        const embedder = await cpuEmbedder();
        for (const b of batches) {
          const pick = crypto.getRandomValues(new Uint32Array(1))[0] % b.rows.length;
          const row = b.rows[pick];
          const { vectors } = await embedder.embed([row.text]);
          const c = cosine(vectors[0], row.vector);
          const res = await api<{ verdict: string }>("/api/review", {
            body: { leaseId: b.leaseId, sampledRowId: row.rowId, cosine: c },
          });
          setChecks((l) =>
            [
              {
                leaseId: b.leaseId,
                provider: b.provider,
                backend: b.backend,
                rowId: row.rowId,
                cosine: c,
                verdict: res.verdict,
                at: Date.now(),
              },
              ...l,
            ].slice(0, 200),
          );
        }
        setCheckError(null);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) setCheckError(errorMessage(err));
      } finally {
        reviewing.current = false;
        refresh();
      }
    })();
  }, [live, pendingReviews, id, refresh]);

  if (!escrow) return <Notice tone="warn">Escrow is unavailable. Restore the original contract configuration to access this job.</Notice>;
  if (loadError && !job) return <Notice tone="bad">{loadError}</Notice>;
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
    if (
      unfinished > 0 &&
      !confirm(
        `${unfinished} rows are not accepted yet and will not be paid. Settling stops all work on this job. Continue?`,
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
      setActionError(errorMessage(err));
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
      setActionError(errorMessage(err));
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
      {actionError && <Notice tone="bad">{actionError}</Notice>}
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
            <Card title="Progress">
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
                    <span className="mono">{short(p.wallet)}</span>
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

            <Card title="Escrow">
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
                  <Button busy={!!action} onClick={settle}>
                    {job.status === "settling"
                      ? "Finish settlement"
                      : unfinished
                        ? `Settle now (${job.counts.accepted} accepted)`
                        : "Approve and settle"}
                  </Button>
                )}
                {(job.status === "funded" || job.status === "settling") && job.expired && (
                  <Button variant="secondary" busy={!!action} onClick={refund}>
                    Refund deposit
                  </Button>
                )}
              </div>
              {job.status === "settling" && !job.expired && (
                <p className="mt-2 text-xs text-muted">
                  Work is frozen. Approve the receipt in MetaMask before the deadline.
                </p>
              )}
            </Card>
          </div>

          {job.counts.accepted > 0 && !job.purged && <OutputPanel job={job} />}

          {checkError && <Notice tone="bad">{checkError}</Notice>}
          <details className="rounded-xl border border-line px-5 py-4">
            <summary className="font-medium">
              Spot checks{" "}
              <span className="ml-2 text-xs font-normal text-muted">
                Cosine ≥ {COSINE_THRESHOLD} · {job.quarantined} quarantined
              </span>
            </summary>
            <p className="my-3 text-[13px] text-muted">
              One random CPU check per {BATCH_SIZE} rows catches a single bad row {(100 / BATCH_SIZE).toFixed(2)}% of the
              time. It can’t verify hardware. Use trusted providers and verify all rows for evaluation.
            </p>
            {checks.length === 0 ? (
              <p className="text-sm text-black/50">{live ? "Waiting for batches…" : "No spot checks in this session."}</p>
            ) : (
              <div className="max-h-56 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="text-left text-black/55">
                    <tr>
                      <th>Batch</th>
                      <th>Provider</th>
                      <th>Row</th>
                      <th>Cosine</th>
                      <th>Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {checks.map((c) => (
                      <tr key={c.leaseId} className="border-t border-black/5">
                        <td className="mono py-1">{c.leaseId.slice(0, 8)}</td>
                        <td className="mono">
                          {short(c.provider)} {c.backend.toUpperCase()}
                        </td>
                        <td className="mono">{c.rowId}</td>
                        <td className="mono">{c.cosine.toFixed(5)}</td>
                        <td>
                          <Badge tone={c.verdict === "accepted" ? "good" : "bad"}>{c.verdict}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>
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

function OutputPanel({ job }: { job: JobView }) {
  const [rows, setRows] = useState<OutputRow[] | null>(null);
  const [loadedFor, setLoadedFor] = useState(-1);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<{
    checked: number;
    min: number;
    mean: number;
    below: { id: string; cosine: number }[];
  } | null>(null);
  const [evalResult, setEvalResult] = useState<QueryResult[] | null>(null);
  const [evalSaved, setEvalSaved] = useState(false);

  const ensureRows = async (): Promise<OutputRow[]> => {
    if (rows && loadedFor === job.counts.accepted) return rows;
    const out = await api<{ rows: OutputRow[] }>(`/api/jobs/${job.id}/output?include=text`);
    setRows(out.rows);
    setLoadedFor(job.counts.accepted);
    return out.rows;
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const doSearch = () =>
    run("search", async () => {
      const [r, e] = await Promise.all([ensureRows(), cpuEmbedder()]);
      setHits(await search(e, query, r, 5));
    });

  const doExport = () =>
    run("export", async () => {
      const out = await api(`/api/jobs/${job.id}/output`);
      downloadJson(`embeddings-${job.id.slice(0, 8)}.json`, out);
    });

  const doVerify = () =>
    run("verify", async () => {
      const [r, e] = await Promise.all([ensureRows(), cpuEmbedder()]);
      const accepted = r.filter((x) => x.vector && x.text);
      const { vectors } = await embedAll(
        e,
        accepted.map((x) => x.text!),
      );
      const cos = accepted.map((x, i) => ({ id: x.id, cosine: cosine(vectors[i], x.vector!) }));
      setVerify({
        checked: cos.length,
        min: Math.min(...cos.map((c) => c.cosine)),
        mean: cos.reduce((s, c) => s + c.cosine, 0) / cos.length,
        below: cos.filter((c) => c.cosine < COSINE_THRESHOLD),
      });
    });

  const doEval = () =>
    run("eval", async () => {
      const [r, e, queries] = await Promise.all([ensureRows(), cpuEmbedder(), loadEvalQueries()]);
      setEvalResult(await runEvalQueries(e, r, queries));
      setEvalSaved(false);
    });

  const saveEval = () =>
    run("save", async () => {
      if (!evalResult || !job.completedAt || !job.fundedAt) return;
      await api("/api/eval", {
        body: {
          label: job.label || "remote",
          kind: "job",
          jobId: job.id,
          rowCount: job.rowCount,
          completionMs: job.completedAt - job.fundedAt,
          coldStartMs: Math.max(...job.providers.map((p) => p.coldStartMs)),
          retries: job.retries,
          queries: evalResult,
        },
      });
      setEvalSaved(true);
    });

  return (
    <Card
      title="Output"
      right={
        <Badge tone={job.complete && job.counts.failed === 0 ? "good" : "warn"}>
          {job.complete && job.counts.failed === 0 ? "complete" : `partial: ${job.rowCount - job.counts.accepted} missing`}
        </Badge>
      }
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim() && !busy) doSearch();
        }}
      >
        <input
          className="field flex-1 basis-56"
          aria-label="Search passages"
          placeholder="Search by meaning…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button type="submit" disabled={!query.trim() || !!busy} busy={busy === "search"}>
          <Search size={15} />
          Search
        </Button>
        <Button type="button" variant="secondary" disabled={!!busy} busy={busy === "export"} onClick={doExport}>
          <Download size={15} />
          Export JSON
        </Button>
      </form>
      <p className="mt-2 text-xs text-muted">Top 5 matches · Free local search</p>
      {error && (
        <div className="mt-2">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}
      {hits && (
        <ol className="mt-3 divide-y divide-line">
          {hits.map((h, i) => (
            <li key={h.id} className="py-3 text-sm wrap-anywhere">
              <div className="flex items-center gap-2">
                <span className="text-black/40">{i + 1}.</span>
                <strong className="font-medium">{h.title}</strong>
                {h.title !== h.id && <span className="mono text-xs text-muted">{h.id}</span>}
                <span className="mono ml-auto text-xs">{h.score.toFixed(4)}</span>
              </div>
              <p className="mt-1 text-[13px] text-muted">{h.excerpt}</p>
            </li>
          ))}
        </ol>
      )}

      <details className="mt-4 border-t border-line pt-4">
        <summary className="text-[13px] font-medium">Verification and evaluation</summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 text-sm">
            <div className="font-medium">Full verification</div>
            <p className="text-xs text-black/55">Recheck all accepted passages on this CPU.</p>
            <Button variant="secondary" disabled={!!busy} busy={busy === "verify"} onClick={doVerify}>
              Run full comparison
            </Button>
            {verify && (
              <div className="text-xs">
                {verify.checked} rows · min cosine <span className="mono">{verify.min.toFixed(6)}</span> · mean{" "}
                <span className="mono">{verify.mean.toFixed(6)}</span> ·{" "}
                <Badge tone={verify.below.length ? "bad" : "good"}>
                  {verify.below.length} below {COSINE_THRESHOLD}
                </Badge>
              </div>
            )}
          </div>
          <div className="space-y-2 text-sm wrap-anywhere">
            <div className="font-medium">Evaluation run</div>
            <p className="text-xs text-black/55">Test five queries under “{job.label || "remote"}”.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={!!busy} busy={busy === "eval"} onClick={doEval}>
                Run queries
              </Button>
              <Button
                variant="secondary"
                disabled={!!busy || !evalResult || !job.completedAt || evalSaved}
                busy={busy === "save"}
                onClick={saveEval}
              >
                {evalSaved ? "Recorded" : "Record run"}
              </Button>
            </div>
            {!job.completedAt && <p className="text-xs text-muted">Recording needs a finished job.</p>}
            {evalResult && (
              <ul className="text-xs">
                {evalResult.map((q) => (
                  <li key={q.query}>
                    <Badge tone={q.found ? "good" : "bad"}>{q.hits}/5</Badge> {q.query}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </details>
    </Card>
  );
}
