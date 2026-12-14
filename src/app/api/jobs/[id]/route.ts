import type { Hex } from "viem";
import { requireWallet } from "@/lib/server/auth";
import { STATUS, readJobStatus } from "@/lib/server/chain";
import { handler, json } from "@/lib/server/http";
import { getJob, isExpired, markClosedFromChain, requireOwnedJob } from "@/lib/server/jobs";
import { jobView } from "@/lib/server/job-queries";
import { sweepExpiredLeases } from "@/lib/server/scheduler";

const lastChainCheck = new Map<string, number>();

/** Progress, retries, accepted counts and settlement status, for the owner only. */
export const GET = handler(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  let job = requireOwnedJob(id, wallet);
  const now = Date.now();
  sweepExpiredLeases(now);

  // After the deadline anyone may close the job on-chain; notice that.
  if ((job.status === "funded" || job.status === "settling") && isExpired(job, now)) {
    const last = lastChainCheck.get(job.id) ?? 0;
    if (now - last > 15_000) {
      lastChainCheck.set(job.id, now);
      try {
        const status = await readJobStatus(job.chain_job_id as Hex);
        if (status === STATUS.Refunded) markClosedFromChain(job, "refunded", now);
        if (status === STATUS.Settled) markClosedFromChain(job, "settled", now);
        job = getJob(job.id)!;
      } catch {
        // RPC hiccup: keep the cached state.
      }
    }
  }
  return json(jobView(job, now));
});
