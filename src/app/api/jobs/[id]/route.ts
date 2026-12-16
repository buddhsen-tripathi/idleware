import { requireWallet } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";
import { isExpired, isOpenForWork, requireOwnedJob } from "@/lib/server/jobs";
import { jobView } from "@/lib/server/job-queries";
import { sweepExpiredLeases } from "@/lib/server/scheduler";
import { reconcileEscrow } from "@/lib/server/settlement";

/** Progress and settlement status for the owner only. */
export const GET = handler(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  if (isOpenForWork(job)) sweepExpiredLeases();

  if (job.status === "settling" || (job.status === "funded" && isExpired(job))) {
    try {
      return json(jobView(await reconcileEscrow(job)));
    } catch {
      // Keep completed output accessible during an RPC outage, without inviting a duplicate payment.
      return json({ ...jobView(requireOwnedJob(id, wallet)), syncPending: true });
    }
  }
  return json(jobView(requireOwnedJob(id, wallet)));
});
