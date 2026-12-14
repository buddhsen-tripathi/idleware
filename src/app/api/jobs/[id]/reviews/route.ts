import { requireWallet } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";
import { pendingReviews } from "@/lib/server/scheduler";

export const GET = handler(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  return json({ batches: pendingReviews(wallet, id) });
});
