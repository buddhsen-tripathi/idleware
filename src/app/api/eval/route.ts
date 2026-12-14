import { randomUUID } from "node:crypto";
import { requireWallet } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { HttpError, handler, json, readJson } from "@/lib/server/http";

interface EvalRow {
  id: string;
  label: string;
  kind: string;
  job_id: string | null;
  row_count: number;
  completion_ms: number;
  cold_start_ms: number | null;
  retries: number;
  queries_json: string;
  created_at: number;
}

export const GET = handler(async () => {
  const owner = await requireWallet();
  const rows = db().prepare("SELECT * FROM eval_runs WHERE owner = ? ORDER BY created_at").all(owner) as EvalRow[];
  return json({
    runs: rows.map((r) => ({
      id: r.id,
      label: r.label,
      kind: r.kind,
      jobId: r.job_id,
      rowCount: r.row_count,
      completionMs: r.completion_ms,
      coldStartMs: r.cold_start_ms,
      retries: r.retries,
      queries: JSON.parse(r.queries_json),
      createdAt: r.created_at,
    })),
  });
});

export const POST = handler(async (req: Request) => {
  const owner = await requireWallet();
  const b = await readJson<Record<string, unknown>>(req, 50_000);
  const label = typeof b.label === "string" ? b.label.trim().slice(0, 60) : "";
  if (!label) throw new HttpError(400, "bad_label", "label is required");
  const kind = b.kind === "local" ? "local" : "job";
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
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
      kind,
      typeof b.jobId === "string" ? b.jobId : null,
      owner,
      num(b.rowCount) ?? 0,
      completion,
      num(b.coldStartMs),
      num(b.retries) ?? 0,
      JSON.stringify(Array.isArray(b.queries) ? b.queries.slice(0, 20) : []),
      Date.now(),
    );
  return json({ id }, 201);
});

export const DELETE = handler(async (req: Request) => {
  const owner = await requireWallet();
  const id = new URL(req.url).searchParams.get("id");
  db().prepare("DELETE FROM eval_runs WHERE id = ? AND owner = ?").run(id, owner);
  return json({ ok: true });
});
