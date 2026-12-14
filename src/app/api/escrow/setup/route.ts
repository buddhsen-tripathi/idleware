import { requireWallet } from "@/lib/server/auth";
import { configuredEscrow, isTxHash, publicClient } from "@/lib/server/chain";
import { escrowArtifact, setupEnabled, verifyDeployment } from "@/lib/server/deployment";
import { handler, HttpError, json, readJson } from "@/lib/server/http";
import { SEPOLIA_CHAIN_ID } from "@/lib/config";

export const POST = handler(async (req: Request) => {
  if (!setupEnabled(req) || req.headers.get("origin") !== `http://${req.headers.get("host")}`)
    throw new HttpError(403, "setup_disabled", "Escrow setup is disabled.");
  const wallet = await requireWallet();
  if (configuredEscrow()) throw new HttpError(409, "already_configured", "Escrow is already configured. Refresh this page.");
  const { txHash } = await readJson<{ txHash?: unknown }>(req, 512);
  const artifact = escrowArtifact();
  if (txHash === undefined) {
    // Make sure the coordinator can verify this transaction before asking the user to pay gas.
    if ((await publicClient().getChainId()) !== SEPOLIA_CHAIN_ID)
      throw new HttpError(502, "wrong_chain", "The coordinator RPC must use Sepolia.");
    return json({ bytecode: artifact.bytecode });
  }
  if (!isTxHash(txHash)) throw new HttpError(400, "bad_hash", "Enter the deployment transaction hash.");
  return json({ address: await verifyDeployment(txHash, wallet, artifact) });
});
