import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TransactionReceiptNotFoundError, isAddressEqual, type Address, type Hex } from "viem";
import { publicChainId, SEPOLIA_CHAIN_ID } from "../config";
import { configuredEscrow, publicClient } from "./chain";
import { db } from "./db";
import { HttpError } from "./http";

// Explicitly enabled only for a loopback-bound setup server, never for a shared demo.
export function setupEnabled(req: Request) {
  return (
    process.env.IDLEWARE_ESCROW_SETUP === "1" &&
    publicChainId() === SEPOLIA_CHAIN_ID &&
    /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.get("host") ?? "")
  );
}

export function escrowArtifact(): { bytecode: Hex; deployedBytecode: Hex } {
  try {
    const file = path.join(process.cwd(), "contracts/artifacts/contracts/EmbeddingEscrow.sol/EmbeddingEscrow.json");
    const artifact = JSON.parse(readFileSync(file, "utf8"));
    if (
      artifact.contractName === "EmbeddingEscrow" &&
      artifact.bytecode?.length > 2 &&
      artifact.deployedBytecode?.length > 2
    )
      return artifact;
  } catch {
    // A normal web build does not require Hardhat artifacts.
  }
  throw new HttpError(503, "missing_artifact", "Compile EmbeddingEscrow before setup.");
}

export async function verifyDeployment(hash: Hex, wallet: string, artifact: ReturnType<typeof escrowArtifact>) {
  const client = publicClient();
  if ((await client.getChainId()) !== SEPOLIA_CHAIN_ID)
    throw new HttpError(502, "wrong_chain", "The coordinator RPC must use Sepolia.");
  const receipt = await client.getTransactionReceipt({ hash }).catch((err) => {
    if (err instanceof TransactionReceiptNotFoundError) return null;
    throw new HttpError(502, "rpc_unavailable", "Sepolia RPC unavailable. Retry verification shortly.");
  });
  if (!receipt) throw new HttpError(409, "not_confirmed", "Waiting for the Sepolia receipt. Retry verification shortly.");
  const address = receipt.contractAddress;
  if (receipt.status !== "success" || receipt.to || !address || !isAddressEqual(receipt.from, wallet as Address))
    throw new HttpError(422, "wrong_deployment", "Use a successful contract deployment from your connected wallet.");

  const [tx, code] = await Promise.all([client.getTransaction({ hash }), client.getCode({ address })]);
  if (tx.input !== artifact.bytecode || code !== artifact.deployedBytecode)
    throw new HttpError(422, "wrong_bytecode", "This deployment does not match the compiled EmbeddingEscrow contract.");

  // Concurrent requests can confirm the same transaction, but can never replace the first deployment.
  db()
    .prepare("INSERT OR IGNORE INTO escrow_deployments(chain_id, address, tx_hash) VALUES (?, ?, ?)")
    .run(SEPOLIA_CHAIN_ID, address, hash);
  if (configuredEscrow() !== address)
    throw new HttpError(409, "already_configured", "Escrow is already configured. Refresh this page.");
  return address;
}
