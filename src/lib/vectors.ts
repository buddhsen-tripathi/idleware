import { EMBEDDING_DIMS, NORM_MAX, NORM_MIN } from "./config";

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function norm(a: ArrayLike<number>): number {
  return Math.sqrt(dot(a, a));
}

/** Cosine similarity. CPU and GPU float results differ slightly, so compare with this. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const d = norm(a) * norm(b);
  return d === 0 ? 0 : dot(a, b) / d;
}

export type VectorProblem = "length" | "non_finite" | "norm";

export function checkVector(v: unknown): VectorProblem | null {
  if (!Array.isArray(v) || v.length !== EMBEDDING_DIMS) return "length";
  for (const x of v) if (typeof x !== "number" || !Number.isFinite(x)) return "non_finite";
  const n = norm(v as number[]);
  if (n < NORM_MIN || n > NORM_MAX) return "norm";
  return null;
}

export interface RankedHit {
  index: number;
  score: number;
}

/** Rank normalized vectors by dot product with a normalized query vector. */
export function topK(query: ArrayLike<number>, vectors: (ArrayLike<number> | null)[], k: number): RankedHit[] {
  const hits: RankedHit[] = [];
  vectors.forEach((v, index) => {
    if (v) hits.push({ index, score: dot(query, v) });
  });
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, k);
}
