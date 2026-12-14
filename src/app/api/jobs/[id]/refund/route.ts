import { requireWallet } from "@/lib/server/auth";
import { confirmedEscrowReceipt, escrowEvents, isTxHash } from "@/lib/server/chain";
import { HttpError, handler, json, readJson } from "@/lib/server/http";
import { applyRefund, requireOwnedJob } from "@/lib/server/jobs";
import { jobView } from "@/lib/server/job-queries";

export const POST = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  const { txHash } = await readJson<{ txHash?: unknown }>(req, 1_000);
  if (!isTxHash(txHash)) throw new HttpError(400, "bad_tx", "txHash must be a transaction hash");
  const { receipt } = await confirmedEscrowReceipt(txHash);
  const log = escrowEvents(receipt, "JobRefunded").find((l) => l.args.jobId.toLowerCase() === job.chain_job_id.toLowerCase());
  if (!log) throw new HttpError(422, "no_event", "No JobRefunded event for this job in that transaction");
  return json(jobView(applyRefund(job, { jobId: log.args.jobId }, { hash: txHash, logIndex: log.logIndex })));
});
