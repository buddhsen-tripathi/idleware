import { useEffect, useRef, useState } from "react";
import { Badge, Notice, short } from "@/components/ui";
import { ApiError, api } from "@/lib/client/api";
import { cpuEmbedder } from "@/lib/client/embedder";
import { BATCH_SIZE, COSINE_THRESHOLD } from "@/lib/config";
import { errorMessage } from "@/lib/client/wallet";
import type { JobView } from "@/lib/server/job-queries";
import { cosine } from "@/lib/vectors";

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

export function SpotChecks({ job, refresh }: { job: JobView; refresh: () => Promise<unknown> }) {
  const { id, pendingReviews } = job;
  const live = job.status === "funded" && !job.expired;
  const reviewing = useRef(false);
  const [checks, setChecks] = useState<CheckLog[]>([]);
  const [checkError, setCheckError] = useState<string | null>(null);

  // Watch each new snapshot. A new batch can replace the previous one without changing the count.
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
        void refresh();
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) setCheckError(errorMessage(err));
      } finally {
        reviewing.current = false;
      }
    })();
  }, [live, pendingReviews, id, job, refresh]);

  return (
    <>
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
  );
}
