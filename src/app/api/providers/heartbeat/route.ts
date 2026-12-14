import { requireWallet } from "@/lib/server/auth";
import { handler, json, readJson } from "@/lib/server/http";
import { goOffline, heartbeat } from "@/lib/server/providers";

export const POST = handler(async (req: Request) => {
  const wallet = await requireWallet();
  const body = await readJson<{ deviceId?: unknown; paused?: unknown; offline?: unknown }>(req, 2_000);
  if (body.offline === true) {
    goOffline(wallet, body.deviceId);
    return json({ ok: true });
  }
  return json({ provider: heartbeat(wallet, body.deviceId, body.paused === true) });
});
