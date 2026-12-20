import { Badge, short } from "@/components/ui";
import { BATCH_SIZE, COSINE_THRESHOLD } from "@/lib/config";
import type { JobView } from "@/lib/server/job-queries";

export function SpotChecks({ job }: { job: JobView }) {
  const live = job.status === "funded" && !job.expired;
  return (
    <details className="rounded-xl border border-line px-5 py-4">
      <summary className="font-medium">
        Spot checks{" "}
        <span className="ml-2 text-xs font-normal text-muted">
          Cosine ≥ {COSINE_THRESHOLD} · {job.quarantined} quarantined
        </span>
      </summary>
      <p className="my-3 text-[13px] text-muted">
        The server recomputes one random row per {BATCH_SIZE} on its CPU, which catches a single bad row{" "}
        {(100 / BATCH_SIZE).toFixed(2)}% of the time. It can’t verify hardware. Use trusted providers and verify all rows
        for evaluation.
      </p>
      {job.checks.length === 0 ? (
        <p className="text-sm text-black/50">{live ? "Waiting for batches…" : "No batches were checked."}</p>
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
              {job.checks.map((c) => (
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
  );
}
