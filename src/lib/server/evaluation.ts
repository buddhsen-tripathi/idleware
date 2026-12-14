import "server-only";
import { randomUUID } from "node:crypto";
import presets from "../../../public/data/eval-queries.json";
import { db } from "./db";
import { HttpError } from "./http";
import { requireOwnedJob } from "./jobs";

// Only the preset question and aggregate score belong in a saved run.
// Apply the same projection to older runs that included matching row IDs.
function queryScores(input: unknown) {
  if (!Array.isArray(input)) return [];
  return presets.flatMap(({ query }) => {
    const hits = input.find((item) => item?.query === query)?.hits;
    return Number.isInteger(hits) && hits >= 0 && hits <= 5 ? [{ query, hits: Number(hits), found: hits > 0 }] : [];
  });
}

interface EvalRow {
  id: string;
  label: string;
  kind: "local" | "job";
  job_id: string | null;
  row_count: number;
  completion_ms: number;
  cold_start_ms: number | null;
  retries: number;
  queries_json: string;
  created_at: number;
}

export function listRuns(owner: string) {
  const rows = db().prepare("SELECT * FROM eval_runs WHERE owner = ? ORDER BY created_at").all(owner) as EvalRow[];
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    kind: r.kind,
    jobId: r.job_id,
    rowCount: r.row_count,
    completionMs: r.completion_ms,
    coldStartMs: r.cold_start_ms,
    retries: r.retries,
    queries: queryScores(JSON.parse(r.queries_json)),
    createdAt: r.created_at,
  }));
}

export type EvaluationRun = ReturnType<typeof listRuns>[number];

export function saveRun(owner: string, b: Record<string, unknown>) {
  const label = typeof b.label === "string" ? b.label.trim().slice(0, 60) : "";
  if (!label) throw new HttpError(400, "bad_label", "label is required");
  if (b.kind !== "local" && b.kind !== "job") throw new HttpError(400, "bad_kind", "Expected local or job");
  const jobId = b.kind === "job" ? requireOwnedJob(String(b.jobId), owner).id : null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  const completion = num(b.completionMs);
  if (completion === null || completion < 0) throw new HttpError(400, "bad_completion", "completionMs is required");
  const id = randomUUID();
  db()
    .prepare(
      `INSERT INTO eval_runs (id, label, kind, job_id, owner, row_count, completion_ms, cold_start_ms, retries, queries_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      label,
      b.kind,
      jobId,
      owner,
      num(b.rowCount) ?? 0,
      completion,
      num(b.coldStartMs),
      num(b.retries) ?? 0,
      JSON.stringify(queryScores(b.queries)),
      Date.now(),
    );
  return id;
}

export function deleteRun(owner: string, id: string) {
  db().prepare("DELETE FROM eval_runs WHERE id = ? AND owner = ?").run(id, owner);
}
