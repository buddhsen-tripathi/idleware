"use client";
import type { Backend } from "../config";
import type { WorkerRequest } from "./embedder.worker";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Promise wrapper around the Transformers.js Web Worker. */
export class Embedder {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  loaded = false;
  loadMs = 0;

  constructor(
    public backend: Backend,
    onProgress?: (p: { file?: string; progress?: number }) => void,
  ) {
    this.worker = new Worker(new URL("./embedder.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as { id?: number; ok?: boolean; error?: string; type?: string };
      if (msg.type === "progress") return onProgress?.(msg as { file?: string; progress?: number });
      const p = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
      if (!p) return;
      this.pending.delete(msg.id!);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(msg.error ?? "Worker error"));
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || "Worker crashed"));
      this.pending.clear();
    };
  }

  private call<T>(req: DistributiveOmit<WorkerRequest, "id">): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...req, id });
    });
  }

  /** Download and initialise the model. Returns the cold-start time in ms. */
  async load(): Promise<number> {
    const r = await this.call<{ loadMs: number }>({ type: "load", backend: this.backend });
    this.loaded = true;
    this.loadMs = r.loadMs;
    return r.loadMs;
  }

  async embed(texts: string[]): Promise<{ vectors: number[][]; ms: number }> {
    return this.call({ type: "embed", texts });
  }

  async tokenCounts(texts: string[]): Promise<number[]> {
    const r = await this.call<{ counts: number[] }>({ type: "tokenize", texts });
    return r.counts;
  }

  terminate() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("Stopped"));
    this.pending.clear();
  }
}

/** Shared CPU embedder for search, full comparison and token counting. */
let shared: Embedder | null = null;
let sharedLoad: Promise<Embedder> | null = null;

export function cpuEmbedder(): Promise<Embedder> {
  shared ??= new Embedder("cpu");
  sharedLoad ??= shared.load().then(() => shared!);
  sharedLoad.catch(() => {
    shared?.terminate();
    shared = null;
    sharedLoad = null;
  });
  return sharedLoad;
}

let tokenizerOnly: Embedder | null = null;
export function tokenCounter(): Embedder {
  tokenizerOnly ??= new Embedder("cpu");
  return tokenizerOnly;
}

export async function webgpuInfo(): Promise<{ available: boolean; adapter?: string; reason?: string }> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return { available: false, reason: "WebGPU is not available in this browser" };
  try {
    const adapter = (await gpu.requestAdapter()) as { info?: { vendor?: string; architecture?: string; description?: string } } | null;
    if (!adapter) return { available: false, reason: "No WebGPU adapter found" };
    const info = adapter.info;
    const name = [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(" ");
    return { available: true, adapter: name || "WebGPU adapter" };
  } catch (err) {
    return { available: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
