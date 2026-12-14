import { keccak256, stringToHex, type Hex } from "viem";
import { EMBEDDING_DIMS, MAX_TOKENS, MODEL_DTYPE, MODEL_ID, MODEL_REVISION, type ComputeMode } from "./config";

export interface ManifestInput {
  chainId: number;
  escrow: string;
  jobId: Hex;
  requester: string;
  compute: ComputeMode;
  providers: string[];
  unitPriceWei: bigint;
  deadlineMinutes: number;
  rows: { id: string; text: string }[];
}

/** Stable JSON: object keys sorted, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function hashText(text: string): Hex {
  return keccak256(stringToHex(text));
}

export function buildManifest(m: ManifestInput) {
  return {
    version: 1,
    chainId: m.chainId,
    escrow: m.escrow.toLowerCase(),
    jobId: m.jobId,
    requester: m.requester.toLowerCase(),
    model: {
      id: MODEL_ID,
      revision: MODEL_REVISION,
      dtype: MODEL_DTYPE,
      pooling: "mean",
      normalize: true,
      dims: EMBEDDING_DIMS,
      maxTokens: MAX_TOKENS,
    },
    compute: m.compute,
    providers: m.providers.map((p) => p.toLowerCase()),
    unitPriceWei: m.unitPriceWei.toString(),
    rowCount: m.rows.length,
    deadlineMinutes: m.deadlineMinutes,
    rows: m.rows.map((r) => [r.id, hashText(r.text)]),
  };
}

export function manifestHash(m: ManifestInput): Hex {
  return keccak256(stringToHex(canonicalJson(buildManifest(m))));
}

export function jobIdFor(draftId: string): Hex {
  return keccak256(stringToHex(`idleware-job:${draftId}`));
}
