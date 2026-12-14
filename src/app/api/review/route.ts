import { requireWallet } from "@/lib/server/auth";
import { handler, json, readJson } from "@/lib/server/http";
import { recordReview } from "@/lib/server/scheduler";

export const POST = handler(async (req: Request) => {
  const wallet = await requireWallet();
  const body = await readJson<Record<string, unknown>>(req, 10_000);
  return json(recordReview(wallet, { leaseId: body.leaseId, sampledRowId: body.sampledRowId, cosine: body.cosine }));
});
