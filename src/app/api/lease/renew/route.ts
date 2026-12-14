import { requireWallet } from "@/lib/server/auth";
import { handler, json, readJson } from "@/lib/server/http";
import { renewLease } from "@/lib/server/scheduler";

export const POST = handler(async (req: Request) => {
  const wallet = await requireWallet();
  const body = await readJson<{ leaseId?: unknown; token?: unknown }>(req, 2_000);
  return json(renewLease(wallet, body.leaseId, body.token));
});
