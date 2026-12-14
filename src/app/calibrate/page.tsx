"use client";
import { useEffect, useState } from "react";
import { Badge, Button, Card, Notice, Stat, ms } from "@/components/ui";
import { Embedder, webgpuInfo } from "@/lib/client/embedder";
import { downloadJson, embedAll, search, type IndexedRow, type SearchHit } from "@/lib/client/search";
import { COSINE_THRESHOLD, MODEL_ID, MODEL_REVISION, type Backend } from "@/lib/config";
import { parseCsv } from "@/lib/input";
import { cosine } from "@/lib/vectors";

interface BackendRun {
  backend: Backend;
  coldStartMs: number;
  embedMs: number;
  rate: number;
  vectors: number[][];
}

interface Report {
  passages: number;
  runs: Omit<BackendRun, "vectors">[];
  comparison: { min: number; mean: number; p05: number; below: number } | null;
  userAgent: string;
  at: string;
}

export default function CalibratePage() {
  const [rows, setRows] = useState<IndexedRow[]>([]);
  const [gpu, setGpu] = useState<{ available: boolean; adapter?: string; reason?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [cpuVectors, setCpuVectors] = useState<number[][] | null>(null);
  const [cpu, setCpu] = useState<Embedder | null>(null);
  const [query, setQuery] = useState("how computers learn from examples");
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  useEffect(() => {
    webgpuInfo().then(setGpu);
    fetch("/data/sample-courses.csv")
      .then((r) => r.text())
      .then((t) => setRows(parseCsv(t).rows.slice(0, 50).map((r) => ({ id: r.id, title: r.title, text: r.text, vector: null }))));
  }, []);

  const runBackend = async (backend: Backend, texts: string[]): Promise<{ run: BackendRun; embedder: Embedder }> => {
    const e = new Embedder(backend);
    const coldStartMs = await e.load();
    await e.embed(texts.slice(0, 16)); // warm-up (kernel compilation)
    const { vectors, ms: embedMs } = await embedAll(e, texts);
    return { run: { backend, coldStartMs, embedMs, rate: texts.length / (embedMs / 1000), vectors }, embedder: e };
  };

  const calibrate = async () => {
    setError(null);
    setReport(null);
    const texts = rows.map((r) => r.text!);
    const runs: BackendRun[] = [];
    try {
      setBusy(`Embedding ${texts.length} passages on CPU…`);
      const c = await runBackend("cpu", texts);
      runs.push(c.run);
      cpu?.terminate();
      setCpu(c.embedder);
      setCpuVectors(c.run.vectors);
      if (gpu?.available) {
        setBusy(`Embedding ${texts.length} passages on GPU…`);
        try {
          const g = await runBackend("gpu", texts);
          g.embedder.terminate();
          runs.push(g.run);
        } catch (err) {
          setError(`GPU run failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      let comparison: Report["comparison"] = null;
      if (runs.length === 2) {
        const cos = runs[0].vectors.map((v, i) => cosine(v, runs[1].vectors[i])).sort((a, b) => a - b);
        comparison = {
          min: cos[0],
          mean: cos.reduce((s, x) => s + x, 0) / cos.length,
          p05: cos[Math.floor(cos.length * 0.05)],
          below: cos.filter((x) => x < COSINE_THRESHOLD).length,
        };
      }
      setReport({
        passages: texts.length,
        runs: runs.map(({ vectors: _v, ...r }) => r),
        comparison,
        userAgent: navigator.userAgent,
        at: new Date().toISOString(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const doSearch = async () => {
    if (!cpu || !cpuVectors) return;
    const ten = rows.slice(0, 10).map((r, i) => ({ ...r, vector: cpuVectors[i] }));
    setHits(await search(cpu, query, ten, 5));
  };

  return (
    <div className="space-y-5">
      <div className="max-w-3xl">
        <h1 className="text-2xl font-semibold tracking-tight">Calibrate this browser</h1>
        <p className="mt-1 text-sm text-black/65">
          Step 1 of the demo: embed {rows.length || 50} known passages on CPU (WebAssembly) and GPU (WebGPU) with {MODEL_ID} at
          revision <span className="mono">{MODEL_REVISION.slice(0, 10)}</span>, compare them by cosine similarity, and try local
          search on the first ten descriptions. Run it on every target browser before benchmarking. The spot-check threshold is
          frozen at <strong>{COSINE_THRESHOLD}</strong>.
        </p>
      </div>

      <Card title="CPU vs GPU">
        <div className="mb-3 text-sm">
          WebGPU: {gpu === null ? "checking…" : gpu.available ? <Badge tone="good">{gpu.adapter}</Badge> : <Badge tone="warn">{gpu.reason}</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <Button disabled={!rows.length} busy={!!busy} onClick={calibrate}>Run calibration on {rows.length} passages</Button>
          {busy && <span className="text-sm text-black/60">{busy}</span>}
          {report && <Button variant="secondary" onClick={() => downloadJson("calibration-report.json", report)}>Download report</Button>}
        </div>
        {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
        {report && (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {report.runs.map((r) => (
                <Stat key={r.backend} label={`${r.backend.toUpperCase()} warm rate`} value={`${r.rate.toFixed(1)}/s`} hint={`cold start ${ms(r.coldStartMs)} · ${ms(r.embedMs)} for ${report.passages}`} />
              ))}
            </div>
            {report.comparison ? (
              <div className="text-sm">
                Min cosine <span className="mono">{report.comparison.min.toFixed(6)}</span> · 5th percentile{" "}
                <span className="mono">{report.comparison.p05.toFixed(6)}</span> · mean <span className="mono">{report.comparison.mean.toFixed(6)}</span>{" "}
                {report.comparison.below === 0 ? (
                  <Badge tone="good">all {report.passages} ≥ {COSINE_THRESHOLD}: threshold holds</Badge>
                ) : (
                  <Badge tone="bad">{report.comparison.below} below {COSINE_THRESHOLD}: do not benchmark on this browser</Badge>
                )}
              </div>
            ) : (
              <Notice tone="warn">Only one backend ran, so there is nothing to compare. Use a WebGPU-capable browser for the GPU side.</Notice>
            )}
          </div>
        )}
      </Card>

      <Card title="Local search on ten descriptions">
        <div className="flex gap-2">
          <input className="flex-1 rounded-md border border-black/15 px-2 py-1.5 text-sm" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doSearch()} />
          <Button disabled={!cpuVectors} onClick={doSearch}>Search</Button>
        </div>
        {!cpuVectors && <p className="mt-2 text-xs text-black/50">Run calibration first; search uses its CPU vectors.</p>}
        {hits && (
          <ol className="mt-3 space-y-1 text-sm">
            {hits.map((h) => (
              <li key={h.id}>
                <span className="mono mr-2 text-xs">{h.score.toFixed(4)}</span>
                <strong>{h.title}</strong> <span className="text-xs text-black/50">{h.excerpt}</span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
