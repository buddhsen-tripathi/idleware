import "server-only";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  BATCH_SIZE,
  COSINE_THRESHOLD,
  EMBEDDING_DIMS,
  IDLE_POLL_MS,
  LEASE_RENEW_MS,
  LEASE_TTL_MS,
  MAX_ROW_ATTEMPTS,
  MODEL_ID,
  MODEL_REVISION,
} from "../config";
import { checkVector } from "../vectors";
import { db, fromBlob, toBlob } from "./db";
import { HttpError } from "./http";
import { getJob, isOpenForWork, jobProviders, requireOwnedJob, type JobRow } from "./jobs";
import { matchesCompute, requireDevice } from "./providers";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export interface LeaseRow {
  id: string;
  job_id: string;
  provider: string;
  device_id: string;
  backend: "cpu" | "gpu";
  token_hash: string;
  row_ids_json: string;
  status: "active" | "expired" | "rejected" | "review" | "accepted" | "quarantined" | "cancelled";
  created_at: number;
  expires_at: number;
  submitted_at: number | null;
  reviewed_at: number | null;
  compute_ms: number | null;
  vectors: Buffer | null;
  reason: string | null;
  sample_row_id: string | null;
  sample_cosine: number | null;
}

function getLease(id: unknown): LeaseRow | undefined {
  if (typeof id !== "string") return undefined;
  return db().prepare("SELECT * FROM leases WHERE id = ?").get(id) as LeaseRow | undefined;
}

function tokenMatches(lease: LeaseRow, token: unknown): boolean {
  if (typeof token !== "string") return false;
  const a = Buffer.from(sha256(token));
  const b = Buffer.from(lease.token_hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Return abandoned rows to the queue. Called lazily before every scheduling decision. */
export function sweepExpiredLeases(now = Date.now()) {
  const d = db();
  const expired = d.prepare("SELECT id, job_id FROM leases WHERE status = 'active' AND expires_at < ?").all(now) as {
    id: string;
    job_id: string;
  }[];
  if (!expired.length) return 0;
  d.transaction(() => {
    for (const l of expired) {
      d.prepare("UPDATE leases SET status='expired', reason='lease expired' WHERE id = ? AND status='active'").run(l.id);
      const res = d
        .prepare("UPDATE rows SET status='pending', lease_id=NULL, attempts=attempts+1 WHERE lease_id = ? AND status='leased'")
        .run(l.id);
      d.prepare("UPDATE jobs SET retries = retries + ? WHERE id = ?").run(res.changes > 0 ? 1 : 0, l.job_id);
    }
  })();
  return expired.length;
}

export interface LeaseResponse {
  leaseId: string;
  token: string;
  jobId: string;
  expiresAt: number;
  renewEveryMs: number;
  model: { id: string; revision: string };
  rows: { rowId: string; text: string }[];
}

/**
 * Hand up to 16 pending rows to an eligible, qualified device. One active batch
 * per provider; idle workers are told to wait two seconds before polling again.
 */
export function leaseBatch(
  wallet: string,
  deviceId: unknown,
  now = Date.now(),
): { lease: LeaseResponse } | { lease: null; retryAfterMs: number; reason: string } {
  const provider = requireDevice(wallet, deviceId);
  const d = db();
  d.prepare("UPDATE providers SET last_seen = ?, paused = 0 WHERE wallet = ?").run(now, provider.wallet);
  sweepExpiredLeases(now);

  const active = d.prepare("SELECT * FROM leases WHERE provider = ? AND status = 'active'").get(provider.wallet) as
    | LeaseRow
    | undefined;
  if (active) {
    throw new HttpError(409, "active_batch", "Finish or let the current batch expire before taking another", {
      leaseId: active.id,
      expiresAt: active.expires_at,
    });
  }

  const jobs = (
    d.prepare("SELECT * FROM jobs WHERE status = 'funded' AND deadline_at > ? ORDER BY funded_at").all(now + 5_000) as JobRow[]
  ).filter((j) => jobProviders(j).includes(provider.wallet) && matchesCompute(provider.backend, j.compute));

  for (const job of jobs) {
    const result = d.transaction(() => {
      const rows = d
        .prepare(
          `SELECT row_id, text FROM rows WHERE job_id = ? AND status = 'pending'
             AND (excluded_provider IS NULL OR excluded_provider != ?)
           ORDER BY position LIMIT ?`,
        )
        .all(job.id, provider.wallet, BATCH_SIZE) as { row_id: string; text: string }[];
      if (!rows.length) return null;
      const id = randomUUID();
      const token = randomBytes(32).toString("hex");
      const expiresAt = now + LEASE_TTL_MS;
      d.prepare(
        `INSERT INTO leases (id, job_id, provider, device_id, backend, token_hash, row_ids_json, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      ).run(id, job.id, provider.wallet, provider.device_id, provider.backend, sha256(token), JSON.stringify(rows.map((r) => r.row_id)), now, expiresAt);
      const mark = d.prepare("UPDATE rows SET status='leased', lease_id=? WHERE job_id=? AND row_id=? AND status='pending'");
      for (const r of rows) {
        if (mark.run(id, job.id, r.row_id).changes !== 1) throw new Error("row raced");
      }
      d.prepare("UPDATE jobs SET first_lease_at = COALESCE(first_lease_at, ?) WHERE id = ?").run(now, job.id);
      return {
        leaseId: id,
        token,
        jobId: job.id,
        expiresAt,
        renewEveryMs: LEASE_RENEW_MS,
        model: { id: MODEL_ID, revision: MODEL_REVISION },
        rows: rows.map((r) => ({ rowId: r.row_id, text: r.text })),
      };
    })();
    if (result) return { lease: result };
  }
  return { lease: null, retryAfterMs: IDLE_POLL_MS, reason: jobs.length ? "no_pending_rows" : "no_jobs" };
}

function requireActiveLease(wallet: string, leaseId: unknown, token: unknown, now: number): LeaseRow {
  sweepExpiredLeases(now);
  const lease = getLease(leaseId);
  if (!lease) throw new HttpError(404, "no_lease", "Unknown batch");
  if (lease.provider !== wallet.toLowerCase() || !tokenMatches(lease, token)) {
    throw new HttpError(403, "not_lease_owner", "This batch belongs to another provider or token");
  }
  if (lease.status !== "active") {
    throw new HttpError(410, "lease_gone", `Batch is no longer active (${lease.status}); late results are rejected`);
  }
  return lease;
}

export function renewLease(wallet: string, leaseId: unknown, token: unknown, now = Date.now()) {
  const lease = requireActiveLease(wallet, leaseId, token, now);
  const job = getJob(lease.job_id)!;
  if (!isOpenForWork(job, now)) throw new HttpError(410, "job_closed", "The job closed or reached its deadline");
  const expiresAt = now + LEASE_TTL_MS;
  db().prepare("UPDATE leases SET expires_at = ? WHERE id = ?").run(expiresAt, lease.id);
  db().prepare("UPDATE providers SET last_seen = ? WHERE wallet = ?").run(now, lease.provider);
  return { expiresAt };
}

/** Requeue rows of a failed batch; optionally steer them away from the failing provider. */
function requeue(job: JobRow, lease: LeaseRow, mode: "rejected" | "quarantined") {
  const d = db();
  const others = jobProviders(job).filter((p) => p !== lease.provider);
  const rowIds = JSON.parse(lease.row_ids_json) as string[];
  for (const rowId of rowIds) {
    const row = d.prepare("SELECT attempts, quarantine_count FROM rows WHERE job_id=? AND row_id=?").get(job.id, rowId) as {
      attempts: number;
      quarantine_count: number;
    };
    if (mode === "quarantined") {
      // Retry once on another eligible device, if the job has one.
      if (row.quarantine_count === 0 && others.length > 0) {
        d.prepare(
          "UPDATE rows SET status='pending', lease_id=NULL, quarantine_count=1, excluded_provider=?, attempts=attempts+1 WHERE job_id=? AND row_id=?",
        ).run(lease.provider, job.id, rowId);
      } else {
        d.prepare("UPDATE rows SET status='failed', lease_id=NULL WHERE job_id=? AND row_id=?").run(job.id, rowId);
      }
    } else {
      const failed = row.attempts + 1 >= MAX_ROW_ATTEMPTS;
      d.prepare(
        "UPDATE rows SET status=?, lease_id=NULL, attempts=attempts+1, excluded_provider=? WHERE job_id=? AND row_id=?",
      ).run(failed ? "failed" : "pending", others.length > 0 ? lease.provider : null, job.id, rowId);
    }
  }
  d.prepare("UPDATE jobs SET retries = retries + 1 WHERE id = ?").run(job.id);
}

function markCompleteIfDone(jobId: string, now: number) {
  const left = db()
    .prepare("SELECT COUNT(*) AS n FROM rows WHERE job_id=? AND status IN ('pending','leased','review')")
    .get(jobId) as { n: number };
  if (left.n === 0) db().prepare("UPDATE jobs SET completed_at = COALESCE(completed_at, ?) WHERE id=?").run(now, jobId);
}

export interface ResultInput {
  leaseId: unknown;
  token: unknown;
  results: unknown;
  computeMs?: unknown;
}

/**
 * Accept results only from the active lease owner with the right token. Check
 * row IDs and vectors, then freeze the batch for the requester's review.
 */
export function submitResult(wallet: string, input: ResultInput, now = Date.now()) {
  let lease: LeaseRow;
  try {
    lease = requireActiveLease(wallet, input.leaseId, input.token, now);
  } catch (err) {
    if (err instanceof HttpError && err.code === "lease_gone") {
      const l = getLease(input.leaseId);
      if (l) db().prepare("UPDATE jobs SET late_rejections = late_rejections + 1 WHERE id = ?").run(l.job_id);
    }
    throw err;
  }
  const d = db();
  const job = getJob(lease.job_id)!;
  if (!isOpenForWork(job, now)) {
    d.prepare("UPDATE jobs SET late_rejections = late_rejections + 1 WHERE id = ?").run(job.id);
    throw new HttpError(410, "job_closed", "The job closed or reached its deadline; result rejected");
  }

  const expected = JSON.parse(lease.row_ids_json) as string[];
  const problems: string[] = [];
  const byId = new Map<string, number[]>();
  if (!Array.isArray(input.results)) problems.push("results must be an array");
  else {
    for (const r of input.results as { rowId?: unknown; vector?: unknown }[]) {
      const rowId = typeof r?.rowId === "string" ? r.rowId : "";
      if (!expected.includes(rowId)) problems.push(`unexpected row ${rowId || "(none)"}`);
      else if (byId.has(rowId)) problems.push(`repeated row ${rowId}`);
      else {
        const problem = checkVector(r.vector);
        if (problem) problems.push(`row ${rowId}: ${problem}`);
        byId.set(rowId, r.vector as number[]);
      }
    }
    for (const id of expected) if (!byId.has(id)) problems.push(`missing row ${id}`);
  }

  if (problems.length) {
    d.transaction(() => {
      d.prepare("UPDATE leases SET status='rejected', submitted_at=?, reason=? WHERE id=?").run(
        now,
        problems.slice(0, 5).join("; "),
        lease.id,
      );
      requeue(job, lease, "rejected");
    })();
    throw new HttpError(422, "invalid_result", "Batch rejected", { problems: problems.slice(0, 20) });
  }

  const blob = Buffer.concat(expected.map((id) => toBlob(byId.get(id)!)));
  const computeMs = Number(input.computeMs);
  d.transaction(() => {
    d.prepare("UPDATE leases SET status='review', submitted_at=?, vectors=?, compute_ms=? WHERE id=? AND status='active'").run(
      now,
      blob,
      Number.isFinite(computeMs) && computeMs >= 0 ? Math.round(computeMs) : null,
      lease.id,
    );
    d.prepare("UPDATE rows SET status='review' WHERE lease_id=? AND status='leased'").run(lease.id);
  })();
  db().prepare("UPDATE providers SET last_seen = ? WHERE wallet = ?").run(now, lease.provider);
  return { status: "review", rows: expected.length };
}

/** Batches awaiting the requester's spot check, with their texts and vectors. */
export function pendingReviews(wallet: string, jobId: string) {
  const job = requireOwnedJob(jobId, wallet);
  if (job.purged_at) return [];
  const leases = db()
    .prepare("SELECT * FROM leases WHERE job_id=? AND status='review' ORDER BY submitted_at")
    .all(job.id) as LeaseRow[];
  const textOf = db().prepare("SELECT text FROM rows WHERE job_id=? AND row_id=?");
  return leases.map((l) => {
    const ids = JSON.parse(l.row_ids_json) as string[];
    return {
      leaseId: l.id,
      provider: l.provider,
      backend: l.backend,
      submittedAt: l.submitted_at,
      rows: ids.map((rowId, i) => ({
        rowId,
        text: (textOf.get(job.id, rowId) as { text: string | null } | undefined)?.text ?? "",
        vector: fromBlob(l.vectors!, i * EMBEDDING_DIMS, EMBEDDING_DIMS),
      })),
    };
  });
}

export interface ReviewInput {
  leaseId: unknown;
  sampledRowId: unknown;
  cosine: unknown;
}

/**
 * Record the requester's verdict for one batch. The verdict follows from the
 * requester's CPU recomputation of a randomly chosen row. Passing credits every
 * row atomically; the unique (job, row) credit key prevents double credit.
 */
export function recordReview(wallet: string, input: ReviewInput, now = Date.now()) {
  const lease = getLease(input.leaseId);
  if (!lease) throw new HttpError(404, "no_lease", "Unknown batch");
  const job = requireOwnedJob(lease.job_id, wallet);
  if (lease.status !== "review") throw new HttpError(409, "not_in_review", `Batch is ${lease.status}`);
  if (!isOpenForWork(job, now)) throw new HttpError(409, "job_closed", "The job is closed for review");
  const rowIds = JSON.parse(lease.row_ids_json) as string[];
  if (typeof input.sampledRowId !== "string" || !rowIds.includes(input.sampledRowId)) {
    throw new HttpError(400, "bad_sample", "Sampled row is not in this batch");
  }
  const cos = Number(input.cosine);
  if (!Number.isFinite(cos) || cos < -1.01 || cos > 1.01) throw new HttpError(400, "bad_cosine", "cosine out of range");
  const pass = cos >= COSINE_THRESHOLD;

  const d = db();
  d.transaction(() => {
    const res = d
      .prepare("UPDATE leases SET status=?, vectors=NULL, reviewed_at=?, sample_row_id=?, sample_cosine=? WHERE id=? AND status='review'")
      .run(pass ? "accepted" : "quarantined", now, input.sampledRowId, cos, lease.id);
    if (res.changes !== 1) throw new HttpError(409, "not_in_review", "Batch was already reviewed");
    if (pass) {
      const setRow = d.prepare(
        "UPDATE rows SET status='accepted', vector=?, computed_by=?, backend=?, accepted_at=?, lease_id=? WHERE job_id=? AND row_id=? AND status='review'",
      );
      const credit = d.prepare(
        "INSERT INTO row_credits (job_id, row_id, provider, lease_id, credited_at) VALUES (?, ?, ?, ?, ?)",
      );
      const stride = EMBEDDING_DIMS * Float32Array.BYTES_PER_ELEMENT;
      rowIds.forEach((rowId, i) => {
        const vec = lease.vectors!.subarray(i * stride, (i + 1) * stride);
        if (setRow.run(Buffer.from(vec), lease.provider, lease.backend, now, lease.id, job.id, rowId).changes !== 1) {
          throw new HttpError(409, "row_state", `Row ${rowId} is not awaiting review`);
        }
        credit.run(job.id, rowId, lease.provider, lease.id, now); // PK violation => whole review rolls back
      });
    } else {
      d.prepare("UPDATE rows SET status='leased' WHERE lease_id=? AND status='review'").run(lease.id);
      requeue(job, lease, "quarantined");
    }
  })();
  markCompleteIfDone(job.id, now);
  return { verdict: pass ? "accepted" : "quarantined", cosine: cos, threshold: COSINE_THRESHOLD };
}

/** Provider-side summary: active batch and accepted totals. */
export function providerSummary(wallet: string) {
  const w = wallet.toLowerCase();
  const d = db();
  const active = d.prepare("SELECT id, job_id, expires_at, row_ids_json FROM leases WHERE provider=? AND status='active'").get(w) as
    | { id: string; job_id: string; expires_at: number; row_ids_json: string }
    | undefined;
  const totals = d
    .prepare(
      `SELECT j.id AS jobId, j.status, j.unit_price_wei AS unit, COUNT(c.row_id) AS accepted
       FROM row_credits c JOIN jobs j ON j.id = c.job_id WHERE c.provider = ? GROUP BY j.id ORDER BY j.created_at DESC LIMIT 50`,
    )
    .all(w) as { jobId: string; status: string; unit: string; accepted: number }[];
  const batches = d
    .prepare("SELECT status, COUNT(*) AS n FROM leases WHERE provider=? GROUP BY status")
    .all(w) as { status: string; n: number }[];
  return {
    active: active ? { leaseId: active.id, jobId: active.job_id, expiresAt: active.expires_at, rows: JSON.parse(active.row_ids_json).length } : null,
    jobs: totals,
    batches: Object.fromEntries(batches.map((b) => [b.status, b.n])),
  };
}
