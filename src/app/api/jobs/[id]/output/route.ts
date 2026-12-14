import { requireWallet } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";
import { requireOwnedJob } from "@/lib/server/jobs";
import { jobOutput } from "@/lib/server/job-queries";

/** Accepted vectors in input order; partial jobs mark missing rows explicitly. */
export const GET = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  const includeText = new URL(req.url).searchParams.get("include") === "text";
  return json(jobOutput(job, includeText));
});
