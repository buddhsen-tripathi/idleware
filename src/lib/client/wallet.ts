"use client";
import {
  createPublicClient,
  createWalletClient,
  custom,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hex,
} from "viem";
import { createSiweMessage } from "viem/siwe";
import { appChain } from "../chains";
import { LOCAL_CHAIN_ID, publicChainId } from "../config";
import { escrowAbi } from "../escrowAbi";
import { api } from "./api";

declare global {
  interface Window {
    ethereum?: EIP1193Provider & { isMetaMask?: boolean };
  }
}

export function hasMetaMask(): boolean {
  return typeof window !== "undefined" && !!window.ethereum;
}

function provider(): EIP1193Provider {
  if (!window.ethereum) throw new Error("MetaMask is not installed. Install the browser extension and reload.");
  return window.ethereum;
}

export function walletClient() {
  return createWalletClient({ chain: appChain(), transport: custom(provider()) });
}

export function chainClient() {
  return createPublicClient({ chain: appChain(), transport: custom(provider()) });
}

export async function connectWallet(): Promise<Address> {
  const [address] = await walletClient().requestAddresses();
  await ensureChain();
  return address;
}

export async function ensureChain() {
  const p = provider();
  const want = publicChainId();
  const current = Number(await p.request({ method: "eth_chainId" }));
  if (current === want) return;
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: numberToHex(want) }] });
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 4902 && want === LOCAL_CHAIN_ID) {
      await p.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: numberToHex(want),
            chainName: "Hardhat (local)",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: ["http://127.0.0.1:8545"],
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

/** EIP-4361 login bound to this site, the app chain, a server nonce and a 5-minute expiry. */
export async function signIn(): Promise<string> {
  const address = await connectWallet();
  const { nonce } = await api<{ nonce: string }>("/api/auth/nonce", { method: "POST" });
  const now = new Date();
  const message = createSiweMessage({
    domain: window.location.host,
    address,
    chainId: publicChainId(),
    nonce,
    uri: window.location.origin,
    version: "1",
    statement: "Sign in to the idleware embedding network. This does not send a transaction or cost gas.",
    issuedAt: now,
    expirationTime: new Date(now.getTime() + 5 * 60_000),
  });
  const signature = await walletClient().signMessage({ account: address, message });
  const res = await api<{ wallet: string }>("/api/auth/verify", { body: { message, signature } });
  return res.wallet.toLowerCase();
}

async function send(
  escrow: Address,
  account: Address,
  functionName: "fundJob" | "settle" | "refundExpired" | "withdraw",
  args: readonly unknown[],
  value?: bigint,
): Promise<Hex> {
  await ensureChain();
  const client = walletClient();
  const pc = chainClient();
  // Simulate first so a revert shows a readable reason before MetaMask opens.
  const { request } = await pc.simulateContract({
    address: escrow,
    abi: escrowAbi,
    functionName,
    args: args as never,
    account,
    value,
  } as never);
  const hash = await client.writeContract(request as never);
  const receipt = await pc.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted");
  return hash;
}

export function escrowAt(address: Address) {
  return {
    address,
    fundJob: (
      account: Address,
      a: {
        jobId: Hex;
        providers: Address[];
        rowCount: number;
        unitPrice: bigint;
        manifestHash: Hex;
        durationSeconds: number;
      },
    ) =>
      send(
        address,
        account,
        "fundJob",
        [a.jobId, a.providers, a.rowCount, a.unitPrice, a.manifestHash, BigInt(a.durationSeconds)],
        BigInt(a.rowCount) * a.unitPrice,
      ),
    settle: (account: Address, jobId: Hex, counts: number[], receiptHash: Hex) =>
      send(address, account, "settle", [jobId, counts, receiptHash]),
    refundExpired: (account: Address, jobId: Hex) => send(address, account, "refundExpired", [jobId]),
    withdraw: (account: Address) => send(address, account, "withdraw", []),
    credits: async (account: Address) =>
      chainClient().readContract({ address, abi: escrowAbi, functionName: "credits", args: [account] }),
  };
}

export function errorMessage(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { shortMessage?: string; message?: string; code?: number };
    if (e.code === 4001) return "Request rejected in MetaMask";
    if (e.shortMessage) return e.shortMessage;
    if (e.message) return e.message;
  }
  return String(err);
}
