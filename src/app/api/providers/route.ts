import { COMPUTE_MODES, type ComputeMode } from "@/lib/config";
import { requireWallet } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";
import { classPool, matchesCompute, readyProviders } from "@/lib/server/providers";

/** Ready providers in the class pool, optionally filtered by compute mode. */
export const GET = handler(async (req: Request) => {
  await requireWallet();
  const raw = new URL(req.url).searchParams.get("compute") ?? "auto";
  const compute = (COMPUTE_MODES as readonly string[]).includes(raw) ? (raw as ComputeMode) : "auto";
  const all = readyProviders("auto");
  return json({
    providers: all.filter((p) => matchesCompute(p.backend, compute)),
    counts: {
      auto: all.length,
      cpu: all.filter((p) => p.backend === "cpu").length,
      gpu: all.filter((p) => p.backend === "gpu").length,
    },
    pooled: classPool() !== null,
  });
});
