import "server-only";
import type { Hex } from "viem";
import { escrowAbi } from "../escrowAbi";
import { publicChainId } from "../config";
import {
  confirmationsRequired,
  confirmedEscrowReceipt,
  escrowEvents,
  isTxHash,
  publicClient,
  readJobStatus,
  requireEscrow,
  STATUS,
} from "./chain";
import { HttpError } from "./http";
import { applyRefund, applySettlement, markClosedFromChain, requireOwnedJob, type JobRow } from "./jobs";

type CloseEvent = "JobSettled" | "JobRefunded";

/** The wallet callback and a later page load can observe the same confirmation. */
export async function recordClosure(job: JobRow, kind: CloseEvent, txHash: Hex) {
  const { receipt, blockTime } = await confirmedEscrowReceipt(txHash);
  const current = requireOwnedJob(job.id, job.owner);
  const matches = (id: Hex) => id.toLowerCase() === current.chain_job_id.toLowerCase();
  const hash = txHash.toLowerCase();
  const at = Number(blockTime) * 1000;

  if (kind === "JobSettled") {
    const log = escrowEvents(receipt, kind).find((event) => matches(event.args.jobId));
    if (!log) throw new HttpError(422, "no_event", "No JobSettled event for this job in that transaction");
    if (current.settle_tx === hash) return current;
    return applySettlement(current, log.args, { hash, logIndex: log.logIndex }, at);
  }
  const log = escrowEvents(receipt, kind).find((event) => matches(event.args.jobId));
  if (!log) throw new HttpError(422, "no_event", "No JobRefunded event for this job in that transaction");
  if (current.refund_tx === hash) return current;
  return applyRefund(current, log.args, { hash, logIndex: log.logIndex }, at);
}

/** Recover a mined transaction even if the tab closed before the wallet callback. */
export async function reconcileEscrow(job: JobRow): Promise<JobRow> {
  if (job.status !== "settling" && job.status !== "funded") return job;
  if (!isTxHash(job.fund_tx)) throw new HttpError(409, "not_funded", "Missing funding transaction");
  const client = publicClient();
  if ((await client.getChainId()) !== publicChainId()) throw new HttpError(502, "wrong_chain", "Check the coordinator network");
  const head = (await client.getBlockNumber({ cacheTime: 0 })) - confirmationsRequired() + 1n;
  if (head < 0n) throw new HttpError(409, "not_confirmed", "Waiting for confirmations.");
  const address = requireEscrow();
  const status = await readJobStatus(job.chain_job_id, head);
  if (status === STATUS.Open) return requireOwnedJob(job.id, job.owner);
  if (status !== STATUS.Settled && status !== STATUS.Refunded) {
    throw new HttpError(502, "unknown_job", "Escrow could not find this job on the configured network.");
  }

  const settled = status === STATUS.Settled;
  const kind = settled ? "JobSettled" : "JobRefunded";
  const { blockNumber: start } = await client.getTransactionReceipt({ hash: job.fund_tx });
  // Bound historical log queries. Settlement happens near funding, refunds can happen much later.
  const span = 1999n;
  const fromBlock = !settled && head - start > span ? head - span : start;
  const toBlock = head - fromBlock > span ? fromBlock + span : head;
  const events = await client.getContractEvents({
    address, abi: escrowAbi, eventName: kind, args: { jobId: job.chain_job_id }, fromBlock, toBlock,
  });
  const event = events.find((e) => e.args.jobId?.toLowerCase() === job.chain_job_id.toLowerCase());
  if (event?.transactionHash) return recordClosure(job, kind, event.transactionHash);

  // For older jobs outside the lookup window, still prevent a second wallet prompt.
  if (head - start <= span) throw new HttpError(409, "not_confirmed", "Waiting for the escrow event to be indexed.");
  markClosedFromChain(job, settled ? "settled" : "refunded");
  return requireOwnedJob(job.id, job.owner);
}
