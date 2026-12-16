import { requireWallet } from "@/lib/server/auth";
import { isTxHash } from "@/lib/server/chain";
import { HttpError, handler, json, readJson } from "@/lib/server/http";
import { requireOwnedJob } from "@/lib/server/jobs";
import { recordClosure } from "@/lib/server/settlement";
import { jobView } from "@/lib/server/job-queries";

export const POST = handler(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const wallet = await requireWallet();
  const { id } = await ctx.params;
  const job = requireOwnedJob(id, wallet);
  const { txHash } = await readJson<{ txHash?: unknown }>(req, 1_000);
  if (!isTxHash(txHash)) throw new HttpError(400, "bad_tx", "txHash must be a transaction hash");
  return json(jobView(await recordClosure(job, "JobRefunded", txHash)));
});
