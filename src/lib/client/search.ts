"use client";
import { BATCH_SIZE } from "../config";
import { topK } from "../vectors";
import type { Embedder } from "./embedder";

export interface IndexedRow {
  id: string;
  title?: string | null;
  text?: string | null;
  vector: number[] | null;
}

export interface SearchHit {
  id: string;
  title: string;
  excerpt: string;
  score: number;
}

export async function search(embedder: Embedder, query: string, rows: IndexedRow[], k = 5): Promise<SearchHit[]> {
  const { vectors } = await embedder.embed([query]);
  return topK(vectors[0], rows.map((r) => r.vector), k).map(({ index, score }) => {
    const r = rows[index];
    const text = r.text ?? "";
    return {
      id: r.id,
      title: r.title || r.id,
      excerpt: text.length > 220 ? `${text.slice(0, 220)}…` : text,
      score,
    };
  });
}

export interface EvalQuery {
  query: string;
  relevant: string[];
}

export interface QueryResult {
  query: string;
  top: string[];
  hits: number;
  found: boolean;
}

export async function loadEvalQueries(): Promise<EvalQuery[]> {
  const res = await fetch("/data/eval-queries.json");
  return res.json();
}

/** Does each preselected query find a relevant course in the top five? */
export async function runEvalQueries(embedder: Embedder, rows: IndexedRow[], queries: EvalQuery[]): Promise<QueryResult[]> {
  const out: QueryResult[] = [];
  for (const q of queries) {
    const hits = await search(embedder, q.query, rows, 5);
    const top = hits.map((h) => h.id);
    const n = top.filter((id) => q.relevant.includes(id)).length;
    out.push({ query: q.query, top, hits: n, found: n > 0 });
  }
  return out;
}

/** Embed all texts in batches of 16, as providers do. */
export async function embedAll(
  embedder: Embedder,
  texts: string[],
  onProgress?: (done: number) => void,
): Promise<{ vectors: number[][]; ms: number }> {
  const t0 = performance.now();
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const r = await embedder.embed(texts.slice(i, i + BATCH_SIZE));
    vectors.push(...r.vectors);
    onProgress?.(vectors.length);
  }
  return { vectors, ms: performance.now() - t0 };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
