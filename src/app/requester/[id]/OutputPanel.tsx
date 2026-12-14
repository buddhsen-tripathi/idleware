import { Download, Search } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, Notice } from "@/components/ui";
import { api } from "@/lib/client/api";
import { cpuEmbedder } from "@/lib/client/embedder";
import { COSINE_THRESHOLD } from "@/lib/config";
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
import type { JobView } from "@/lib/server/job-queries";
import { cosine } from "@/lib/vectors";

interface OutputRow extends IndexedRow {
  position: number;
  status: string;
  provider?: string | null;
  backend?: string | null;
}

export function OutputPanel({ job }: { job: JobView }) {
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
