import "server-only";
import path from "node:path";
import { MODEL_DTYPE, MODEL_ID, MODEL_REVISION } from "../config";
import { QUALIFICATION_PASSAGES } from "../qualification";

type Transformers = typeof import("@huggingface/transformers");
type Tokenizer = Awaited<ReturnType<Transformers["AutoTokenizer"]["from_pretrained"]>>;
type Extractor = Awaited<ReturnType<Transformers["pipeline"]>>;

const g = globalThis as unknown as {
  __iwTransformers?: Promise<Transformers>;
  __iwTokenizer?: Promise<Tokenizer>;
  __iwExtractor?: Promise<Extractor>;
  __iwReference?: Promise<number[][]>;
};

function transformers(): Promise<Transformers> {
  g.__iwTransformers ??= import("@huggingface/transformers").then((t) => {
    t.env.cacheDir = process.env.HF_CACHE_DIR ?? path.resolve(".cache/hf");
    t.env.allowLocalModels = false;
    return t;
  });
  return g.__iwTransformers;
}

function tokenizer(): Promise<Tokenizer> {
  g.__iwTokenizer ??= transformers().then((t) =>
    t.AutoTokenizer.from_pretrained(MODEL_ID, { revision: MODEL_REVISION }),
  );
  g.__iwTokenizer.catch(() => (g.__iwTokenizer = undefined));
  return g.__iwTokenizer;
}

/** Token count per passage, including the [CLS] and [SEP] special tokens. */
export async function countTokens(texts: string[]): Promise<number[]> {
  const tok = await tokenizer();
  return texts.map((t) => {
    const enc = tok(t, { add_special_tokens: true }) as { input_ids: { dims: number[] } };
    return enc.input_ids.dims[enc.input_ids.dims.length - 1];
  });
}

function extractor(): Promise<Extractor> {
  g.__iwExtractor ??= transformers().then((t) =>
    t.pipeline("feature-extraction", MODEL_ID, { revision: MODEL_REVISION, dtype: MODEL_DTYPE, device: "cpu" }),
  );
  g.__iwExtractor.catch(() => (g.__iwExtractor = undefined));
  return g.__iwExtractor;
}

export async function embedOnServer(texts: string[]): Promise<number[][]> {
  const ex = (await extractor()) as unknown as (
    t: string[],
    o: { pooling: "mean"; normalize: boolean },
  ) => Promise<{ tolist(): number[][] }>;
  const out = await ex(texts, { pooling: "mean", normalize: true });
  return out.tolist();
}

/** CPU reference embeddings for the qualification batch, computed once per process. */
export function referenceVectors(): Promise<number[][]> {
  g.__iwReference ??= embedOnServer(QUALIFICATION_PASSAGES);
  g.__iwReference.catch(() => (g.__iwReference = undefined));
  return g.__iwReference;
}
