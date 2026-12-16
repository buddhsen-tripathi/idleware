import "server-only";
import { randomUUID } from "node:crypto";
import { keccak256, stringToHex, toHex, type Hex } from "viem";
import {
  COMPUTE_MODES,
  DEADLINE_MINUTES,
  MAX_ROWS,
  MAX_TOKENS,
  MIN_ROWS,
  UNIT_PRICE_WEI,
  type ComputeMode,
} from "../config";
import { canonicalJson, jobIdFor, manifestHash } from "../manifest";
import { db } from "./db";
import { HttpError } from "./http";
import { getProvider, isReady, matchesCompute } from "./providers";

export type JobStatus = "draft" | "funded" | "settling" | "settled" | "refunded";

export interface JobRow {
  id: string;
  chain_job_id: Hex;
  owner: string;
  status: JobStatus;
  compute: ComputeMode;
  providers_json: string;
  unit_price_wei: string;
  row_count: number;
  deadline_minutes: number;
  manifest_hash: Hex;
  label: string | null;
  created_at: number;
  funded_at: number | null;
  deadline_at: number | null;
  fund_tx: string | null;
  completed_at: number | null;
  first_lease_at: number | null;
  receipt_json: string | null;
  receipt_hash: Hex | null;
  settle_counts_json: string | null;
  settle_tx: string | null;
  settled_at: number | null;
  refund_tx: string | null;
  refunded_at: number | null;
  purged_at: number | null;
  retries: number;
  late_rejections: number;
}

export interface DraftRowInput {
  id: string;
  text: string;
  title?: string;
}

export interface DraftInput {
  rows: DraftRowInput[];
  compute: ComputeMode;
  providers: string[];
  deadlineMinutes: number;
  spendingLimitWei: bigint;
  label?: string;
}

export interface DraftContext {
  owner: string;
  chainId: number;
  escrow: string;
  tokenCounts: number[];
  now?: number;
}

export function jobProviders(job: JobRow): string[] {
  return JSON.parse(job.providers_json) as string[];
}

export function getJob(id: string): JobRow | undefined {
  return db().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
}

export function requireOwnedJob(id: string, wallet: string): JobRow {
  const job = getJob(id);
  // Same response for missing and foreign jobs so IDs cannot be probed.
  if (!job || job.owner !== wallet.toLowerCase()) throw new HttpError(404, "not_found", "Job not found");
  return job;
}

/** Structural validation shared by the API before token counting. */
export function validateRowsShape(rows: unknown): DraftRowInput[] {
  if (!Array.isArray(rows)) throw new HttpError(400, "bad_rows", "rows must be an array");
  if (rows.length < MIN_ROWS || rows.length > MAX_ROWS) {
    throw new HttpError(400, "bad_row_count", `Submit between ${MIN_ROWS} and ${MAX_ROWS} passages`);
  }
  const problems: { position: number; id?: string; flag: string }[] = [];
  const seen = new Set<string>();
  const out = rows.map((r, position) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const text = typeof row.text === "string" ? row.text.trim() : "";
    const title = typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, 300) : undefined;
    if (!id || id.length > 128) problems.push({ position, id, flag: "missing_id" });
    else if (seen.has(id)) problems.push({ position, id, flag: "duplicate_id" });
    seen.add(id);
    if (!text) problems.push({ position, id, flag: "empty" });
    else if (text.length > 20_000) problems.push({ position, id, flag: "too_long" });
    return { id, text, title };
  });
  if (problems.length) throw new HttpError(422, "flagged_rows", "Fix flagged rows before funding", { problems });
  return out;
}

export function createDraft(input: DraftInput, ctx: DraftContext) {
  const now = ctx.now ?? Date.now();
  const rows = validateRowsShape(input.rows);
  const tooLong = ctx.tokenCounts
    .map((t, position) => ({ position, id: rows[position].id, tokens: t }))
    .filter((r) => r.tokens > MAX_TOKENS)
    .map((r) => ({ ...r, flag: "too_long" }));
  if (tooLong.length) {
    throw new HttpError(422, "flagged_rows", `Passages over ${MAX_TOKENS} tokens must be shortened or removed`, {
      problems: tooLong,
    });
  }
  if (!COMPUTE_MODES.includes(input.compute)) throw new HttpError(400, "bad_compute", "compute must be auto, cpu or gpu");
  if (!DEADLINE_MINUTES.includes(input.deadlineMinutes as 10)) {
    throw new HttpError(400, "bad_deadline", "deadline must be 10, 20 or 30 minutes");
  }

  const providers = (Array.isArray(input.providers) ? input.providers : []).map((p) => String(p).toLowerCase());
  if (providers.length < 1 || providers.length > 2) throw new HttpError(400, "bad_providers", "Choose one or two providers");
  if (new Set(providers).size !== providers.length) throw new HttpError(400, "bad_providers", "Providers must be distinct");
  for (const p of providers) {
    const row = getProvider(p);
    if (!row || !isReady(row, now)) throw new HttpError(409, "provider_not_ready", `Provider ${p} is not ready`);
    if (!matchesCompute(row.backend, input.compute)) {
      throw new HttpError(409, "provider_mismatch", `Provider ${p} runs ${row.backend.toUpperCase()}, not ${input.compute.toUpperCase()}`);
    }
  }

  const quoteWei = BigInt(rows.length) * UNIT_PRICE_WEI;
  if (input.spendingLimitWei < 0n) throw new HttpError(400, "bad_limit", "Spending limit must be positive");
  if (quoteWei > input.spendingLimitWei) {
    throw new HttpError(422, "over_limit", "The quote is above your spending limit", {
      quoteWei: quoteWei.toString(),
      spendingLimitWei: input.spendingLimitWei.toString(),
    });
  }

  const id = randomUUID();
  const chainJobId = jobIdFor(id);
  const hash = manifestHash({
    chainId: ctx.chainId,
    escrow: ctx.escrow,
    jobId: chainJobId,
    requester: ctx.owner,
    compute: input.compute,
    providers,
    unitPriceWei: UNIT_PRICE_WEI,
    deadlineMinutes: input.deadlineMinutes,
    rows,
  });

  const d = db();
  const insertRow = d.prepare(
    "INSERT INTO rows (job_id, position, row_id, title, text, tokens) VALUES (?, ?, ?, ?, ?, ?)",
  );
  d.transaction(() => {
    d.prepare(
      `INSERT INTO jobs (id, chain_job_id, owner, status, compute, providers_json, unit_price_wei, row_count,
         deadline_minutes, manifest_hash, label, created_at)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      chainJobId,
      ctx.owner.toLowerCase(),
      input.compute,
      JSON.stringify(providers),
      UNIT_PRICE_WEI.toString(),
      rows.length,
      input.deadlineMinutes,
      hash,
      input.label?.slice(0, 60) || null,
      now,
    );
    rows.forEach((r, i) => insertRow.run(id, i, r.id, r.title ?? null, r.text, ctx.tokenCounts[i]));
  })();

  return {
    id,
    chainJobId,
    manifestHash: hash,
    quoteWei: quoteWei.toString(),
    unitPriceWei: UNIT_PRICE_WEI.toString(),
    rowCount: rows.length,
    providers,
    durationSeconds: input.deadlineMinutes * 60,
  };
}

export interface FundedEvent {
  jobId: Hex;
  requester: string;
  providers: readonly string[];
  rowCount: number;
  unitPrice: bigint;
  manifestHash: Hex;
  deadline: bigint;
  deposit: bigint;
}

/** Bind a confirmed JobFunded event to a draft. Each event can fund one draft only. */
export function applyFunding(
  job: JobRow,
  wallet: string,
  event: FundedEvent,
  tx: { hash: string; logIndex: number; blockTime: bigint },
  now = Date.now(),
) {
  if (job.owner !== wallet.toLowerCase()) throw new HttpError(404, "not_found", "Job not found");
  if (job.status !== "draft") throw new HttpError(409, "already_funded", "This draft is already funded and locked");
  const mismatch = (what: string) => new HttpError(422, "event_mismatch", `Funding event does not match the draft: ${what}`);
  if (event.jobId.toLowerCase() !== job.chain_job_id.toLowerCase()) throw mismatch("job id");
  if (event.requester.toLowerCase() !== job.owner) throw mismatch("requester");
  const expected = jobProviders(job);
  if (event.providers.length !== expected.length || event.providers.some((p, i) => p.toLowerCase() !== expected[i])) {
    throw mismatch("providers");
  }
  if (event.rowCount !== job.row_count) throw mismatch("row count");
  if (event.unitPrice !== BigInt(job.unit_price_wei)) throw mismatch("unit price");
  if (event.manifestHash.toLowerCase() !== job.manifest_hash.toLowerCase()) throw mismatch("manifest");
  if (event.deposit !== BigInt(job.row_count) * BigInt(job.unit_price_wei)) throw mismatch("deposit");
  if (event.deadline - tx.blockTime !== BigInt(job.deadline_minutes * 60)) throw mismatch("deadline");

  const d = db();
  d.transaction(() => {
    try {
      d.prepare("INSERT INTO chain_events (tx_hash, log_index, kind, job_id, recorded_at) VALUES (?, ?, 'funded', ?, ?)").run(
        tx.hash.toLowerCase(),
        tx.logIndex,
        job.id,
        now,
      );
    } catch {
      throw new HttpError(409, "event_reused", "This funding event was already used");
    }
    const res = d
      .prepare("UPDATE jobs SET status='funded', funded_at=?, deadline_at=?, fund_tx=? WHERE id=? AND status='draft'")
      .run(now, Number(event.deadline) * 1000, tx.hash.toLowerCase(), job.id);
    if (res.changes !== 1) throw new HttpError(409, "already_funded", "This draft is already funded and locked");
  })();
  return getJob(job.id)!;
}

export function isExpired(job: JobRow, now = Date.now()): boolean {
  return job.deadline_at !== null && now >= job.deadline_at;
}

export function isOpenForWork(job: JobRow, now = Date.now()): boolean {
  return job.status === "funded" && !isExpired(job, now);
}

/** Late confirmations cannot extend the retention window past the original deadline. */
export function closedAt(job: JobRow): number | null {
  const confirmed = job.settled_at ?? job.refunded_at;
  if (job.deadline_at === null) return confirmed;
  return confirmed === null ? job.deadline_at : Math.min(confirmed, job.deadline_at);
}

/**
 * Freeze the job for settlement: stop leasing, cancel in-flight batches and
 * build the receipt the requester approves on-chain. Idempotent.
 */
export function prepareSettlement(job: JobRow, now = Date.now()) {
  if (isExpired(job, now)) throw new HttpError(409, "expired", "The deadline passed. Use refund instead.");
  if (job.status === "settling" && job.receipt_json) {
    return {
      counts: JSON.parse(job.settle_counts_json!) as number[],
      receiptHash: job.receipt_hash!,
      receipt: JSON.parse(job.receipt_json),
    };
  }
  if (job.status !== "funded") throw new HttpError(409, "not_open", "Only a funded, unsettled job can be settled");

  const d = db();
  return d.transaction(() => {
    // Cancel active leases; their rows will not be paid.
    const active = d.prepare("SELECT id FROM leases WHERE job_id = ? AND status = 'active'").all(job.id) as { id: string }[];
    for (const l of active) {
      d.prepare("UPDATE leases SET status='cancelled', reason='settlement' WHERE id = ?").run(l.id);
      d.prepare("UPDATE rows SET status='pending', lease_id=NULL WHERE lease_id = ? AND status='leased'").run(l.id);
    }
    const providers = jobProviders(job);
    const credited = d
      .prepare(
        `SELECT c.provider, c.row_id FROM row_credits c JOIN rows r ON r.job_id = c.job_id AND r.row_id = c.row_id
         WHERE c.job_id = ? ORDER BY r.position`,
      )
      .all(job.id) as { provider: string; row_id: string }[];
    const vectors = d
      .prepare("SELECT vector FROM rows WHERE job_id = ? AND status = 'accepted' ORDER BY position")
      .all(job.id) as { vector: Buffer }[];
    const outputHash = keccak256(toHex(Buffer.concat(vectors.map((v) => v.vector))));
    const receipt = {
      version: 1,
      jobId: job.chain_job_id,
      manifestHash: job.manifest_hash,
      outputHash,
      providers: providers.map((address) => {
        const rows = credited.filter((c) => c.provider === address).map((c) => c.row_id);
        return { address, accepted: rows.length, rows };
      }),
    };
    const counts = receipt.providers.map((p) => p.accepted);
    const receiptHash = keccak256(stringToHex(canonicalJson(receipt)));
    d.prepare(
      "UPDATE jobs SET status='settling', receipt_json=?, receipt_hash=?, settle_counts_json=? WHERE id=? AND status='funded'",
    ).run(JSON.stringify(receipt), receiptHash, JSON.stringify(counts), job.id);
    void now;
    return { counts, receiptHash, receipt };
  })();
}

export interface SettledEvent {
  jobId: Hex;
  acceptedCounts: readonly number[];
  receiptHash: Hex;
}

export function applySettlement(job: JobRow, event: SettledEvent, tx: { hash: string; logIndex: number }, now = Date.now()) {
  if (job.status !== "settling" && job.status !== "funded") throw new HttpError(409, "not_open", "Job is already closed");
  if (event.jobId.toLowerCase() !== job.chain_job_id.toLowerCase()) {
    throw new HttpError(422, "event_mismatch", "Settlement event is for another job");
  }
  const d = db();
  d.transaction(() => {
    try {
      d.prepare("INSERT INTO chain_events (tx_hash, log_index, kind, job_id, recorded_at) VALUES (?, ?, 'settled', ?, ?)").run(
        tx.hash.toLowerCase(),
        tx.logIndex,
        job.id,
        now,
      );
    } catch {
      throw new HttpError(409, "event_reused", "This settlement event was already recorded");
    }
    // Record what the contract actually paid, even if it differs from the coordinator receipt.
    d.prepare(
      "UPDATE jobs SET status='settled', settled_at=?, settle_tx=?, settle_counts_json=?, receipt_hash=? WHERE id=?",
    ).run(now, tx.hash.toLowerCase(), JSON.stringify(event.acceptedCounts.map(Number)), event.receiptHash, job.id);
    d.prepare("UPDATE leases SET status='cancelled', vectors=NULL, reason='settled' WHERE job_id=? AND status IN ('active','review')").run(job.id);
  })();
  return getJob(job.id)!;
}

export function applyRefund(job: JobRow, event: { jobId: Hex }, tx: { hash: string; logIndex: number }, now = Date.now()) {
  if (job.status !== "settling" && job.status !== "funded") throw new HttpError(409, "not_open", "Job is already closed");
  if (event.jobId.toLowerCase() !== job.chain_job_id.toLowerCase()) {
    throw new HttpError(422, "event_mismatch", "Refund event is for another job");
  }
  const d = db();
  d.transaction(() => {
    try {
      d.prepare("INSERT INTO chain_events (tx_hash, log_index, kind, job_id, recorded_at) VALUES (?, ?, 'refunded', ?, ?)").run(
        tx.hash.toLowerCase(),
        tx.logIndex,
        job.id,
        now,
      );
    } catch {
      throw new HttpError(409, "event_reused", "This refund event was already recorded");
    }
    d.prepare("UPDATE jobs SET status='refunded', refunded_at=?, refund_tx=? WHERE id=?").run(now, tx.hash.toLowerCase(), job.id);
    d.prepare("UPDATE leases SET status='cancelled', vectors=NULL, reason='refunded' WHERE job_id=? AND status IN ('active','review')").run(job.id);
  })();
  return getJob(job.id)!;
}

/** Mark a job closed when the chain says so (e.g. someone else called refundExpired). */
export function markClosedFromChain(job: JobRow, status: "settled" | "refunded", now = Date.now()) {
  if (status === "settled") {
    db().prepare("UPDATE jobs SET status='settled', settled_at=COALESCE(settled_at, ?) WHERE id=? AND status IN ('funded','settling')").run(now, job.id);
  } else {
    db().prepare("UPDATE jobs SET status='refunded', refunded_at=COALESCE(refunded_at, ?) WHERE id=? AND status IN ('funded','settling')").run(now, job.id);
  }
}
