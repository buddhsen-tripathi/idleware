import "server-only";
import { randomInt } from "node:crypto";
import { cosine } from "../vectors";
import { db } from "./db";
import { HttpError } from "./http";
import { embedOnServer } from "./model";
import { recordReview, submittedRow } from "./scheduler";

type Embed = (texts: string[]) => Promise<number[][]>;

const RETRY_MS = 10_000;

// Next.js can load this module more than once (instrumentation and routes), so share the queue.
const g = globalThis as unknown as {
  __iwSpotChecks?: Promise<void> | null;
  __iwSpotCheckRetry?: ReturnType<typeof setTimeout> | null;
};

/** Recompute one random row on the coordinator's CPU and record the verdict. */
async function checkBatch(leaseId: string, embed: Embed, clock: () => number) {
  const row = submittedRow(leaseId, randomInt);
  if (!row) return;
  const [reference] = await embed([row.text]);
  try {
    recordReview({ leaseId, sampledRowId: row.rowId, cosine: cosine(reference, row.vector) }, clock());
  } catch (err) {
    // The job closed, or another check finished first, while the model was running.
    if (!(err instanceof HttpError && err.status === 409)) throw err;
  }
}

async function drain(embed: Embed, clock: () => number) {
  try {
    for (;;) {
      const next = db()
        .prepare(
          `SELECT l.id FROM leases l JOIN jobs j ON j.id = l.job_id
           WHERE l.status = 'review' AND j.status = 'funded' AND j.deadline_at > ? ORDER BY l.submitted_at LIMIT 1`,
        )
        .get(clock()) as { id: string } | undefined;
      if (!next) return;
      await checkBatch(next.id, embed, clock);
    }
  } catch {
    // Batches stay in review, so nothing is lost. Never log passage text.
    console.error("[spot-check] check failed; retrying");
    g.__iwSpotCheckRetry ??= setTimeout(() => {
      g.__iwSpotCheckRetry = null;
      void runSpotChecks(embed, clock);
    }, RETRY_MS).unref();
  } finally {
    // Cleared in the same tick as the last empty read, so a new submission always starts a new run.
    g.__iwSpotChecks = null;
  }
}

/** Check every submitted batch, oldest first. Calls made during a run share it. Never rejects. */
export function runSpotChecks(embed: Embed = embedOnServer, clock: () => number = Date.now): Promise<void> {
  g.__iwSpotChecks ??= Promise.resolve().then(() => drain(embed, clock));
  return g.__iwSpotChecks;
}

/** Before settlement: check what providers already submitted for this job, so finished work is paid. */
export async function finishSpotChecks(jobId: string, embed: Embed = embedOnServer, clock: () => number = Date.now) {
  const submitted = db().prepare("SELECT id FROM leases WHERE job_id = ? AND status = 'review' ORDER BY submitted_at").all(jobId) as {
    id: string;
  }[];
  try {
    for (const { id } of submitted) await checkBatch(id, embed, clock);
  } catch {
    throw new HttpError(503, "checks_unfinished", "Submitted batches are still being checked. Try again in a moment.");
  }
}
