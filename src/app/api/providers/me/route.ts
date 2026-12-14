import { requireWallet } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";
import { getProvider, inClassPool, view } from "@/lib/server/providers";
import { providerSummary } from "@/lib/server/scheduler";

export const GET = handler(async () => {
  const wallet = await requireWallet();
  const p = getProvider(wallet);
  return json({
    wallet,
    inPool: inClassPool(wallet),
    provider: p ? view(p) : null,
    deviceId: p?.device_id ?? null,
    ...providerSummary(wallet),
  });
});
