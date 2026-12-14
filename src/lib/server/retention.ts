import "server-only";
import { RETENTION_MS } from "../config";
import { db } from "./db";
import { closedAt, type JobRow } from "./jobs";

/**
 * Delete server copies of text and vectors 24 hours after closure, and drop
 * drafts that were never funded. Run periodically.
 */
export function purgeExpiredData(now = Date.now()) {
  const d = db();
  d.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  d.prepare("DELETE FROM nonces WHERE expires_at < ?").run(now);
  const jobs = d.prepare("SELECT * FROM jobs WHERE purged_at IS NULL AND status != 'draft'").all() as JobRow[];
  let purged = 0;
  for (const job of jobs) {
    const closed = closedAt(job);
    if (closed && closed + RETENTION_MS <= now) {
      d.transaction(() => {
        d.prepare("UPDATE rows SET text=NULL, title=NULL, vector=NULL WHERE job_id=?").run(job.id);
        d.prepare("UPDATE leases SET vectors=NULL WHERE job_id=?").run(job.id);
        d.prepare("UPDATE jobs SET purged_at=? WHERE id=?").run(now, job.id);
      })();
      purged++;
    }
  }
  const drafts = d.prepare("DELETE FROM jobs WHERE status='draft' AND created_at <= ?").run(now - RETENTION_MS);
  return { purged, draftsDeleted: drafts.changes };
}
