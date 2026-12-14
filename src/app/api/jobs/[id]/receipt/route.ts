import { requireWallet } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";
import { prepareSettlement, requireOwnedJob } from "@/lib/server/jobs";

/** Freeze the job and return the accepted counts and receipt hash to approve on-chain. */
export const POST = handler(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  return json(prepareSettlement(job));
});
