import { requireWallet } from "@/lib/server/auth";
import { confirmedEscrowReceipt, escrowEvents, isTxHash } from "@/lib/server/chain";
import { HttpError, handler, json, readJson } from "@/lib/server/http";
import { applySettlement, requireOwnedJob } from "@/lib/server/jobs";
import { jobView } from "@/lib/server/job-queries";

export const POST = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  const { txHash } = await readJson<{ txHash?: unknown }>(req, 1_000);
  if (!isTxHash(txHash)) throw new HttpError(400, "bad_tx", "txHash must be a transaction hash");
  const { receipt } = await confirmedEscrowReceipt(txHash);
  const log = escrowEvents(receipt, "JobSettled").find((l) => l.args.jobId.toLowerCase() === job.chain_job_id.toLowerCase());
  if (!log) throw new HttpError(422, "no_event", "No JobSettled event for this job in that transaction");
  const settled = applySettlement(
    job,
    { jobId: log.args.jobId, acceptedCounts: log.args.acceptedCounts, receiptHash: log.args.receiptHash },
    { hash: txHash, logIndex: log.logIndex },
  );
  return json(jobView(settled));
});
