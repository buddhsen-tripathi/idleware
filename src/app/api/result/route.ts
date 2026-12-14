import { requireWallet } from "@/lib/server/auth";
import { handler, json, readJson } from "@/lib/server/http";
import { submitResult } from "@/lib/server/scheduler";

export const POST = handler(async (req: Request) => {
  const wallet = await requireWallet();
  const body = await readJson<Record<string, unknown>>(req, 2_000_000);
  return json(submitResult(wallet, { leaseId: body.leaseId, token: body.token, results: body.results, computeMs: body.computeMs }));
});
