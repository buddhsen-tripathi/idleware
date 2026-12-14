import "server-only";
import {
  createPublicClient,
  http,
  isAddressEqual,
  parseEventLogs,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { appChain } from "../chains";
import { escrowAddress, publicChainId } from "../config";
import { escrowAbi } from "../escrowAbi";
import { HttpError } from "./http";
import { db } from "./db";

const g = globalThis as unknown as { __iwClient?: PublicClient };

export function publicClient(): PublicClient {
  g.__iwClient ??= createPublicClient({
    chain: appChain(),
    transport: http(process.env.RPC_URL || undefined),
  }) as PublicClient;
  return g.__iwClient;
}

export function configuredEscrow(): Hex | null {
  const pinned = escrowAddress();
  if (pinned) return pinned;
  const row = db().prepare("SELECT address FROM escrow_deployments WHERE chain_id = ?").get(publicChainId()) as
    | { address: Hex }
    | undefined;
  return row?.address ?? null;
}

export function requireEscrow(): Hex {
  const a = configuredEscrow();
  if (!a) throw new HttpError(503, "no_escrow", "Set up escrow before funding a job.");
  return a;
}

export function isTxHash(v: unknown): v is Hex {
  return typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
}

/** Fetch a confirmed, successful receipt of a call to the escrow contract on the right chain. */
export async function confirmedEscrowReceipt(txHash: Hex): Promise<{ receipt: TransactionReceipt; blockTime: bigint }> {
  const client = publicClient();
  const escrow = requireEscrow();
  const chainId = await client.getChainId();
  if (chainId !== publicChainId()) throw new HttpError(502, "wrong_chain", `RPC is on chain ${chainId}`);

  let receipt: TransactionReceipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash });
  } catch {
    throw new HttpError(409, "not_confirmed", "Transaction is not confirmed yet. Try again shortly.");
  }
  if (receipt.status !== "success") throw new HttpError(422, "tx_failed", "Transaction reverted");
  if (!receipt.to || !isAddressEqual(receipt.to, escrow)) {
    throw new HttpError(422, "wrong_contract", "Transaction was not sent to the escrow contract");
  }
  const minConf = BigInt(Number(process.env.MIN_CONFIRMATIONS ?? "1") || 1);
  const head = await client.getBlockNumber({ cacheTime: 0 });
  if (head - receipt.blockNumber + 1n < minConf) {
    throw new HttpError(409, "not_confirmed", "Waiting for more confirmations");
  }
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  return { receipt, blockTime: block.timestamp };
}

export function escrowEvents<N extends "JobFunded" | "JobSettled" | "JobRefunded">(
  receipt: TransactionReceipt,
  eventName: N,
) {
  const escrow = requireEscrow();
  return parseEventLogs({ abi: escrowAbi, logs: receipt.logs, eventName }).filter((l) =>
    isAddressEqual(l.address, escrow),
  );
}

export const STATUS = { None: 0, Open: 1, Settled: 2, Refunded: 3 } as const;

export async function readJobStatus(chainJobId: Hex): Promise<number> {
  const result = await publicClient().readContract({
    address: requireEscrow(),
    abi: escrowAbi,
    functionName: "getJob",
    args: [chainJobId],
  });
  return Number(result[7]);
}
