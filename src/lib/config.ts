// Shared constants used by both the browser and the coordinator server.

export const MODEL_ID = "Xenova/all-MiniLM-L6-v2";
/** Pinned Hugging Face commit of the model repository. */
export const MODEL_REVISION = "751bff37182d3f1213fa05d7196b954e230abad9";
export const MODEL_DTYPE = "fp32" as const;
export const EMBEDDING_DIMS = 384;
/** Maximum passage length in model tokens, including [CLS] and [SEP]. */
export const MAX_TOKENS = 256;

export const MIN_ROWS = 1;
export const MAX_ROWS = 1000;

/** Fixed price per accepted text: 0.000001 test ETH. */
export const UNIT_PRICE_WEI = 1_000_000_000_000n;

export const DEADLINE_MINUTES = [10, 20, 30] as const;
export type DeadlineMinutes = (typeof DEADLINE_MINUTES)[number];

export const COMPUTE_MODES = ["auto", "cpu", "gpu"] as const;
export type ComputeMode = (typeof COMPUTE_MODES)[number];
export type Backend = "cpu" | "gpu";

export const BATCH_SIZE = 16;
export const LEASE_TTL_MS = 60_000;
export const LEASE_RENEW_MS = 15_000;
export const IDLE_POLL_MS = 2_000;
export const JOB_POLL_MS = 2_000;
/** A provider counts as ready if it was seen within this window. */
export const READY_WINDOW_MS = 30_000;
export const HEARTBEAT_MS = 10_000;

/** Norm bounds for submitted vectors (they must be L2-normalized). */
export const NORM_MIN = 0.99;
export const NORM_MAX = 1.01;
/**
 * Spot-check threshold: cosine similarity between a provider's vector and the
 * coordinator's CPU recomputation. Frozen before benchmarking; validate it with
 * the /calibrate page on 50 known passages first.
 */
export const COSINE_THRESHOLD = 0.99;

/** Server copies of text and vectors are deleted this long after a job closes. */
export const RETENTION_MS = 24 * 60 * 60 * 1000;
/** Attempts after which a row that keeps failing structurally is marked failed. */
export const MAX_ROW_ATTEMPTS = 4;

export const SEPOLIA_CHAIN_ID = 11155111;
export const LOCAL_CHAIN_ID = 31337;

export function publicChainId(): number {
  const raw = process.env.NEXT_PUBLIC_CHAIN_ID;
  const id = raw ? Number(raw) : SEPOLIA_CHAIN_ID;
  if (id !== SEPOLIA_CHAIN_ID && id !== LOCAL_CHAIN_ID) {
    throw new Error(`Unsupported NEXT_PUBLIC_CHAIN_ID ${raw}`);
  }
  return id;
}

export function escrowAddress(): `0x${string}` | null {
  const a = process.env.NEXT_PUBLIC_ESCROW_ADDRESS;
  return a && /^0x[0-9a-fA-F]{40}$/.test(a) ? (a as `0x${string}`) : null;
}

export function explorerTx(hash: string): string | null {
  return publicChainId() === SEPOLIA_CHAIN_ID ? `https://sepolia.etherscan.io/tx/${hash}` : null;
}

export function formatEth(wei: bigint, digits = 6): string {
  const neg = wei < 0n;
  const abs = neg ? -wei : wei;
  const whole = abs / 10n ** 18n;
  const frac = (abs % 10n ** 18n).toString().padStart(18, "0").slice(0, Math.max(digits, 1));
  return `${neg ? "-" : ""}${whole}.${frac}`;
}
