"use client";
import type { Hex } from "viem";
import { ApiError, api } from "./api";

/** Confirm a funding transaction with the coordinator, waiting for confirmation. */
export async function confirmFunding(jobId: string, txHash: Hex) {
  return confirmTx(`/api/jobs/${jobId}/fund`, txHash);
}

/** Confirm a submitted escrow transaction with the coordinator. */
export async function confirmTx(path: string, txHash: Hex) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api(path, { body: { txHash } });
    } catch (err) {
      if (err instanceof ApiError && err.code === "not_confirmed" && attempt < 20) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      throw err;
    }
  }
}
