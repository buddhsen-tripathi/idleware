import { defineChain } from "viem";
import { sepolia } from "viem/chains";
import { LOCAL_CHAIN_ID, publicChainId } from "./config";

export const localChain = defineChain({
  id: LOCAL_CHAIN_ID,
  name: "Hardhat (local)",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
  testnet: true,
});

export function appChain() {
  return publicChainId() === LOCAL_CHAIN_ID ? localChain : sepolia;
}
