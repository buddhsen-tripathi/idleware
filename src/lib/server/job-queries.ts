import "server-only";
import { EMBEDDING_DIMS, MODEL_DTYPE, MODEL_ID, MODEL_REVISION, RETENTION_MS } from "../config";
import { db, fromBlob } from "./db";
import { HttpError } from "./http";
import { closedAt, isExpired, isOpenForWork, jobProviders, type JobRow } from "./jobs";
import { getProvider, matchesCompute, view, type ProviderView } from "./providers";

type Counts = Record<"pending" | "leased" | "review" | "accepted" | "failed", number>;

function rowCounts(jobId: string): Counts {
  const counts: Counts = { pending: 0, leased: 0, review: 0, accepted: 0, failed: 0 };
  const rows = db().prepare("SELECT status, COUNT(*) AS n FROM rows WHERE job_id = ? GROUP BY status").all(jobId) as {
    status: keyof Counts;
    n: number;
  }[];
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

function acceptedByProvider(job: JobRow): { address: string; accepted: number }[] {
  const rows = db()
    .prepare("SELECT provider, COUNT(*) AS n FROM row_credits WHERE job_id = ? GROUP BY provider")
    .all(job.id) as { provider: string; n: number }[];
  const map = new Map(rows.map((r) => [r.provider, r.n]));
  return jobProviders(job).map((address) => ({ address, accepted: map.get(address) ?? 0 }));
}

/** Verdicts the coordinator recorded, newest first. At most a few per 16-row batch. */
function spotChecks(jobId: string) {
  return db()
    .prepare(
      `SELECT id AS leaseId, provider, backend, sample_row_id AS rowId, sample_cosine AS cosine, status AS verdict
       FROM leases WHERE job_id = ? AND status IN ('accepted','quarantined') ORDER BY reviewed_at DESC`,
    )
    .all(jobId) as {
    leaseId: string;
    provider: string;
    backend: string;
    rowId: string;
    cosine: number;
    verdict: "accepted" | "quarantined";
  }[];
}

export function jobView(job: JobRow, now = Date.now()) {
  const counts = rowCounts(job.id);
  const providerViews: (ProviderView & { accepted: number })[] = acceptedByProvider(job).map(({ address, accepted }) => {
    const p = getProvider(address);
    return p
      ? { ...view(p, now), accepted }
      : { wallet: address, backend: "cpu", warmRate: 0, coldStartMs: 0, ready: false, accepted };
  });
  const unfinished = counts.pending + counts.leased + counts.review;
  let waitingFor: string | null = null;
  if (isOpenForWork(job, now) && counts.pending > 0) {
    const eligible = providerViews.filter((p) => p.ready && matchesCompute(p.backend, job.compute));
    if (eligible.length === 0) waitingFor = job.compute === "gpu" ? "GPU" : job.compute === "cpu" ? "CPU" : "a provider";
  }
  const checks = spotChecks(job.id);
  const closed = closedAt(job);
  return {
    id: job.id,
    chainJobId: job.chain_job_id,
    status: job.status,
    expired: isExpired(job, now),
    complete: job.status !== "draft" && unfinished === 0,
    compute: job.compute,
    label: job.label,
    rowCount: job.row_count,
    unitPriceWei: job.unit_price_wei,
    quoteWei: (BigInt(job.row_count) * BigInt(job.unit_price_wei)).toString(),
    deadlineMinutes: job.deadline_minutes,
    manifestHash: job.manifest_hash,
    createdAt: job.created_at,
    fundedAt: job.funded_at,
    deadlineAt: job.deadline_at,
    firstLeaseAt: job.first_lease_at,
    completedAt: job.completed_at,
    fundTx: job.fund_tx,
    settleTx: job.settle_tx,
    settledAt: job.settled_at,
    settleCounts: job.settle_counts_json ? (JSON.parse(job.settle_counts_json) as number[]) : null,
    receiptHash: job.receipt_hash,
    refundTx: job.refund_tx,
    refundedAt: job.refunded_at,
    purgeAt: closed ? closed + RETENTION_MS : null,
    purged: !!job.purged_at,
    counts,
    retries: job.retries,
    lateRejections: job.late_rejections,
    checks,
    quarantined: checks.filter((c) => c.verdict === "quarantined").length,
    waitingFor,
    providers: providerViews,
  };
}

export type JobView = ReturnType<typeof jobView>;

export function listJobs(owner: string) {
  // Restrict the join to this wallet's latest jobs and aggregate all statuses in one pass.
  const rows = db()
    .prepare(
      `WITH recent AS (
         SELECT id, status, label, row_count, created_at, deadline_at
         FROM jobs WHERE owner = ? ORDER BY created_at DESC LIMIT 100
       )
       SELECT j.*, COUNT(CASE WHEN r.status='pending' THEN 1 END) AS pending,
         COUNT(CASE WHEN r.status='leased' THEN 1 END) AS leased,
         COUNT(CASE WHEN r.status='review' THEN 1 END) AS review,
         COUNT(CASE WHEN r.status='accepted' THEN 1 END) AS accepted,
         COUNT(CASE WHEN r.status='failed' THEN 1 END) AS failed
       FROM recent j LEFT JOIN rows r ON r.job_id = j.id
       GROUP BY j.id ORDER BY j.created_at DESC`,
    )
    .all(owner.toLowerCase()) as (Pick<JobRow, "id" | "status" | "label" | "row_count" | "created_at" | "deadline_at"> & Counts)[];
  return rows.map((j) => ({
    id: j.id,
    status: j.status,
    label: j.label,
    rowCount: j.row_count,
    createdAt: j.created_at,
    deadlineAt: j.deadline_at,
    counts: { pending: j.pending, leased: j.leased, review: j.review, accepted: j.accepted, failed: j.failed },
  }));
}

export type JobSummary = ReturnType<typeof listJobs>[number];

/** Accepted vectors in input order; missing rows are marked explicitly. */
export function jobOutput(job: JobRow, includeText: boolean) {
  if (job.purged_at) throw new HttpError(410, "purged", "Server copies were deleted 24 hours after the job closed");
  if (job.status === "draft") throw new HttpError(409, "not_funded", "Job is not funded");
  const rows = db()
    .prepare("SELECT position, row_id, title, text, status, vector, computed_by, backend FROM rows WHERE job_id = ? ORDER BY position")
    .all(job.id) as {
    position: number;
    row_id: string;
    title: string | null;
    text: string | null;
    status: string;
    vector: Buffer | null;
    computed_by: string | null;
    backend: string | null;
  }[];
  const missing = rows.filter((r) => r.status !== "accepted" || !r.vector).map((r) => r.row_id);
  return {
    format: "idleware.embeddings.v1",
    jobId: job.id,
    chainJobId: job.chain_job_id,
    manifestHash: job.manifest_hash,
    model: {
      id: MODEL_ID,
      revision: MODEL_REVISION,
      dtype: MODEL_DTYPE,
      pooling: "mean",
      normalized: true,
      dims: EMBEDDING_DIMS,
    },
    complete: missing.length === 0,
    rowCount: rows.length,
    missingCount: missing.length,
    missing,
    rows: rows.map((r) => ({
      position: r.position,
      id: r.row_id,
      ...(includeText ? { title: r.title, text: r.text } : {}),
      status: r.status === "accepted" ? "accepted" : "missing",
      vector: r.status === "accepted" && r.vector ? fromBlob(r.vector) : null,
      ...(includeText ? { provider: r.computed_by, backend: r.backend } : {}),
    })),
  };
}
