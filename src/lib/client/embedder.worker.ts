/// <reference lib="webworker" />
// Runs Transformers.js off the main thread. One worker per backend.
import { AutoTokenizer, env, pipeline } from "@huggingface/transformers";
import { MODEL_DTYPE, MODEL_ID, MODEL_REVISION } from "../config";

env.allowLocalModels = false;

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

let extractor: Extractor | null = null;
let tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>> | null = null;

export type WorkerRequest =
  | { id: number; type: "load"; backend: "cpu" | "gpu" }
  | { id: number; type: "embed"; texts: string[] }
  | { id: number; type: "tokenize"; texts: string[] };

const post = (msg: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    if (req.type === "load") {
      const t0 = performance.now();
      extractor = (await pipeline("feature-extraction", MODEL_ID, {
        revision: MODEL_REVISION,
        dtype: MODEL_DTYPE,
        device: req.backend === "gpu" ? "webgpu" : "wasm",
        progress_callback: (p: { status?: string; progress?: number; file?: string }) => {
          if (p.status === "progress") post({ type: "progress", file: p.file, progress: p.progress });
        },
      })) as unknown as Extractor;
      post({ id: req.id, ok: true, loadMs: performance.now() - t0 });
    } else if (req.type === "embed") {
      if (!extractor) throw new Error("Model not loaded");
      const t0 = performance.now();
      const out = await extractor(req.texts, { pooling: "mean", normalize: true });
      post({ id: req.id, ok: true, vectors: out.tolist(), ms: performance.now() - t0 });
    } else if (req.type === "tokenize") {
      tokenizer ??= await AutoTokenizer.from_pretrained(MODEL_ID, { revision: MODEL_REVISION });
      const counts = req.texts.map((t) => {
        const enc = tokenizer!(t, { add_special_tokens: true }) as { input_ids: { dims: number[] } };
        return enc.input_ids.dims[enc.input_ids.dims.length - 1];
      });
      post({ id: req.id, ok: true, counts });
    }
  } catch (err) {
    post({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
