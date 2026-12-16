import { requireWallet } from "@/lib/server/auth";
import { handler, HttpError, json } from "@/lib/server/http";
import { prepareSettlement, requireOwnedJob } from "@/lib/server/jobs";
import { reconcileEscrow } from "@/lib/server/settlement";

/** Freeze work once. Before retrying, check whether the first transaction already landed. */
export const POST = handler(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  let job = requireOwnedJob(id, wallet);
  if (job.status === "settling") {
    job = await reconcileEscrow(job);
    if (job.status !== "settling") throw new HttpError(409, "already_closed", "Escrow already closed this job.");
  }
  return json(prepareSettlement(job));
});
