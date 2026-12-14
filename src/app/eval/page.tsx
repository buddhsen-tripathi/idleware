"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RequireSession } from "@/components/WalletButton";
import { Badge, Button, Card, Notice, ms } from "@/components/ui";
import { api } from "@/lib/client/api";
import { Embedder, webgpuInfo } from "@/lib/client/embedder";
import { downloadJson, embedAll, loadEvalQueries, median, runEvalQueries, type QueryResult } from "@/lib/client/search";
import type { Backend } from "@/lib/config";
import { parseCsv } from "@/lib/input";

interface Run {
  id: string;
  label: string;
  kind: "local" | "job";
  jobId: string | null;
  rowCount: number;
  completionMs: number;
  coldStartMs: number | null;
  retries: number;
  queries: QueryResult[];
  createdAt: number;
}

const WARM_RUNS = 5;

export default function EvalPage() {
  return (
    <RequireSession>
      <EvalView />
    </RequireSession>
  );
}

function EvalView() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [texts, setTexts] = useState<{ id: string; title?: string; text: string }[]>([]);
  const [source, setSource] = useState("sample-courses.csv");
  const [backend, setBackend] = useState<Backend>("cpu");
  const [gpuOk, setGpuOk] = useState(false);
  const [label, setLabel] = useState("local");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api<{ runs: Run[] }>("/api/eval").then((r) => setRuns(r.runs)), []);
  useEffect(() => {
    load();
    webgpuInfo().then((g) => setGpuOk(g.available));
    fetch("/data/sample-courses.csv").then((r) => r.text()).then((t) => setTexts(parseCsv(t).rows));
  }, [load]);

  const runLocal = async () => {
    setError(null);
    let e: Embedder | null = null;
    try {
      setBusy("Loading model (cold start)…");
      e = new Embedder(backend);
      const coldStartMs = await e.load();
      await e.embed(texts.slice(0, 16).map((t) => t.text)); // warm-up, excluded from timings
      const queries = await loadEvalQueries();
      for (let i = 1; i <= WARM_RUNS; i++) {
        setBusy(`Warm run ${i}/${WARM_RUNS}: embedding ${texts.length} passages…`);
        const { vectors, ms: completionMs } = await embedAll(e, texts.map((t) => t.text));
        const results = await runEvalQueries(e, texts.map((t, j) => ({ ...t, vector: vectors[j] })), queries);
        await api("/api/eval", {
          body: { label: `${label}-${backend}`, kind: "local", rowCount: texts.length, completionMs, coldStartMs, retries: 0, queries: results },
        });
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      e?.terminate();
      setBusy(null);
    }
  };

  const groups = useMemo(() => {
    const by = new Map<string, Run[]>();
    for (const r of runs) by.set(r.label, [...(by.get(r.label) ?? []), r]);
    return [...by.entries()].map(([label, rs]) => ({
      label,
      runs: rs.length,
      rows: rs[0]?.rowCount ?? 0,
      completion: median(rs.map((r) => r.completionMs)),
      coldStart: median(rs.filter((r) => r.coldStartMs !== null).map((r) => r.coldStartMs!)),
      retries: rs.reduce((s, r) => s + r.retries, 0),
      queriesFound: rs.length ? median(rs.map((r) => r.queries.filter((q) => q.found).length)) : null,
      queryCount: rs[0]?.queries.length ?? 0,
      perQuery: (rs[rs.length - 1]?.queries ?? []).map((q) => ({ query: q.query, found: q.found, hits: q.hits })),
    }));
  }, [runs]);

  return (
    <div className="space-y-5">
      <div className="max-w-3xl">
        <h1 className="text-2xl font-semibold tracking-tight">Evaluation</h1>
        <p className="mt-1 text-sm text-black/65">
          Compare local execution, one remote GPU and mixed CPU/GPU over five warm runs each. Remote runs are recorded from a
          finished job&apos;s Output panel (label the job, e.g. <code>remote-gpu</code> or <code>mixed</code>). Completion time is
          measured from funding to the last accepted row; cold start is reported separately.
        </p>
      </div>

      <Card title="Local baseline">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label>
            <div className="text-xs text-black/55">Dataset ({texts.length} rows)</div>
            <input
              type="file"
              accept=".csv"
              onChange={async (ev) => {
                const f = ev.target.files?.[0];
                if (!f) return;
                const parsed = parseCsv(await f.text());
                setTexts(parsed.rows.filter((r) => !r.flags.length));
                setSource(f.name);
              }}
            />
            <div className="text-xs text-black/45">{source}</div>
          </label>
          <label>
            <div className="text-xs text-black/55">Backend</div>
            <select className="rounded-md border border-black/15 px-2 py-1" value={backend} onChange={(e) => setBackend(e.target.value as Backend)}>
              <option value="cpu">CPU (WebAssembly)</option>
              <option value="gpu" disabled={!gpuOk}>GPU (WebGPU)</option>
            </select>
          </label>
          <label>
            <div className="text-xs text-black/55">Label</div>
            <input className="rounded-md border border-black/15 px-2 py-1" value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <Button disabled={!texts.length} busy={!!busy} onClick={runLocal}>Run {WARM_RUNS} warm runs</Button>
        </div>
        {busy && <p className="mt-2 text-sm text-black/60">{busy}</p>}
        {error && <div className="mt-2"><Notice tone="bad">{error}</Notice></div>}
      </Card>

      <Card title="Results" right={runs.length > 0 && <Button variant="secondary" onClick={() => downloadJson("evaluation.json", { groups, runs })}>Download JSON</Button>}>
        {groups.length === 0 ? (
          <p className="text-sm text-black/50">No runs recorded yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-black/55">
              <tr><th className="py-1">Label</th><th>Runs</th><th>Rows</th><th>Median completion</th><th>Median cold start</th><th>Retries (total)</th><th>Queries with a relevant top-5 hit</th></tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.label} className="border-t border-black/5 align-top">
                  <td className="py-2 font-medium">{g.label}</td>
                  <td>{g.runs}{g.runs < WARM_RUNS && <span className="text-xs text-warn"> (need {WARM_RUNS})</span>}</td>
                  <td>{g.rows}</td>
                  <td className="mono">{ms(g.completion)}</td>
                  <td className="mono">{ms(g.coldStart)}</td>
                  <td>{g.retries}</td>
                  <td>
                    <div>{g.queriesFound ?? "–"}/{g.queryCount} (median)</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {g.perQuery.map((q) => (
                        <span key={q.query} title={q.query}><Badge tone={q.found ? "good" : "bad"}>{q.hits}/5</Badge></span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
