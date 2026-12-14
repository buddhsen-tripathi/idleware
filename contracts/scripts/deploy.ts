import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

async function main() {
  const escrow = await hre.viem.deployContract("EmbeddingEscrow");
  const publicClient = await hre.viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  const dir = path.join(__dirname, "..", "deployments");
  mkdirSync(dir, { recursive: true });
  const record = { chainId, address: escrow.address, deployedAt: new Date().toISOString() };
  writeFileSync(path.join(dir, `${chainId}.json`), JSON.stringify(record, null, 2) + "\n");
  console.log(`EmbeddingEscrow deployed to ${escrow.address} on chain ${chainId}`);
  console.log(`Set NEXT_PUBLIC_ESCROW_ADDRESS=${escrow.address} in .env.local`);
  if (chainId === 11155111) console.log(`https://sepolia.etherscan.io/address/${escrow.address}`);
}

main().catch(() => {
  console.error("Deployment failed. Check the selected network, RPC configuration and deployer balance.");
  process.exitCode = 1;
});
