import { currentWallet } from "@/lib/server/auth";
import { configuredEscrow } from "@/lib/server/chain";
import { setupEnabled } from "@/lib/server/deployment";
import { handler, json } from "@/lib/server/http";

export const GET = handler(async (req: Request) => {
  const escrow = configuredEscrow();
  return json({ wallet: await currentWallet(), escrow, canSetup: !escrow && setupEnabled(req) });
});
