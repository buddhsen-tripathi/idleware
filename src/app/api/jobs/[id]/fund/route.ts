import { requireWallet } from "@/lib/server/auth";
import { confirmedEscrowReceipt, escrowEvents, isTxHash } from "@/lib/server/chain";
import { HttpError, handler, json, readJson } from "@/lib/server/http";
import { applyFunding, requireOwnedJob } from "@/lib/server/jobs";
import { jobView } from "@/lib/server/job-queries";

/** Verify the confirmed JobFunded event for this draft and lock it. */
export const POST = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  const { txHash } = await readJson<{ txHash?: unknown }>(req, 1_000);
  if (!isTxHash(txHash)) throw new HttpError(400, "bad_tx", "txHash must be a transaction hash");
  if (job.status !== "draft") throw new HttpError(409, "already_funded", "This draft is already funded and locked");

  const { receipt, blockTime } = await confirmedEscrowReceipt(txHash);
  const log = escrowEvents(receipt, "JobFunded").find((l) => l.args.jobId.toLowerCase() === job.chain_job_id.toLowerCase());
  if (!log) throw new HttpError(422, "no_event", "No JobFunded event for this job in that transaction");
  const funded = applyFunding(
    job,
    wallet,
    {
      jobId: log.args.jobId,
      requester: log.args.requester,
      providers: log.args.providers,
      rowCount: Number(log.args.rowCount),
      unitPrice: log.args.unitPrice,
      manifestHash: log.args.manifestHash,
      deadline: log.args.deadline,
      deposit: log.args.deposit,
    },
    { hash: txHash, logIndex: log.logIndex, blockTime },
  );
  return json(jobView(funded));
});
