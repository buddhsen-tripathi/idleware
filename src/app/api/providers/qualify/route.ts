import { requireWallet } from "@/lib/server/auth";
import { handler, json, readJson, requireString } from "@/lib/server/http";
import { referenceVectors } from "@/lib/server/model";
import { qualify } from "@/lib/server/providers";

export const POST = handler(async (req: Request) => {
  const wallet = await requireWallet();
  const body = await readJson<Record<string, unknown>>(req, 500_000);
  const reference = await referenceVectors();
  const result = qualify(
    wallet,
    {
      deviceId: requireString(body.deviceId, "deviceId", 100),
      backend: body.backend as "cpu" | "gpu",
      coldStartMs: Number(body.coldStartMs),
      warmRate: Number(body.warmRate),
      vectors: body.vectors as number[][],
      adapter: typeof body.adapter === "string" ? body.adapter : undefined,
    },
    reference,
  );
  return json(result);
});
