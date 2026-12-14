import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDatabase, setDatabaseForTests } from "@/lib/server/db";
import { configuredEscrow, requireEscrow } from "@/lib/server/chain";
import { setupEnabled, verifyDeployment } from "@/lib/server/deployment";

const rpc = vi.hoisted(() => ({
  getChainId: vi.fn(),
  getTransactionReceipt: vi.fn(),
  getTransaction: vi.fn(),
  getCode: vi.fn(),
}));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createPublicClient: () => rpc,
}));

const artifact = { bytecode: "0x6000", deployedBytecode: "0x6001" } as const;
const sender = "0x1111111111111111111111111111111111111111";
const address = "0x2222222222222222222222222222222222222222";
const hash = "0x1234";
const receipt = { status: "success", from: sender, to: null, contractAddress: address };

beforeEach(() => {
  setDatabaseForTests(openDatabase(":memory:"));
  vi.stubEnv("NEXT_PUBLIC_ESCROW_ADDRESS", "");
  vi.stubEnv("NEXT_PUBLIC_CHAIN_ID", "11155111");
  vi.stubEnv("IDLEWARE_ESCROW_SETUP", "");
  rpc.getChainId.mockResolvedValue(11155111);
  rpc.getTransactionReceipt.mockResolvedValue(receipt);
  rpc.getTransaction.mockResolvedValue({ input: artifact.bytecode });
  rpc.getCode.mockResolvedValue(artifact.deployedBytecode);
});

afterEach(() => vi.unstubAllEnvs());

it("requires an explicit local Sepolia setup session", () => {
  const local = new Request("http://localhost:3000", { headers: { host: "localhost:3000" } });
  expect(setupEnabled(local)).toBe(false);
  vi.stubEnv("IDLEWARE_ESCROW_SETUP", "1");
  expect(setupEnabled(local)).toBe(true);
  expect(setupEnabled(new Request("https://example.org", { headers: { host: "example.org" } }))).toBe(false);
  vi.stubEnv("NEXT_PUBLIC_CHAIN_ID", "31337");
  expect(setupEnabled(local)).toBe(false);
});

it("keeps the verified contract, scopes it by chain and respects an explicit environment address", async () => {
  expect(configuredEscrow()).toBeNull();
  await expect(verifyDeployment(hash, sender, artifact)).resolves.toBe(address);
  expect(requireEscrow()).toBe(address);
  rpc.getTransactionReceipt.mockResolvedValue({ ...receipt, contractAddress: sender });
  await expect(verifyDeployment("0x4567", sender, artifact)).rejects.toMatchObject({ code: "already_configured" });
  expect(requireEscrow()).toBe(address);
  vi.stubEnv("NEXT_PUBLIC_CHAIN_ID", "31337");
  expect(configuredEscrow()).toBeNull();
  vi.stubEnv("NEXT_PUBLIC_CHAIN_ID", "11155111");
  vi.stubEnv("NEXT_PUBLIC_ESCROW_ADDRESS", sender);
  expect(requireEscrow()).toBe(sender);
});

it("rejects the wrong network, signer, transaction type, init code or deployed bytecode", async () => {
  rpc.getChainId.mockResolvedValueOnce(31337);
  await expect(verifyDeployment(hash, sender, artifact)).rejects.toMatchObject({ code: "wrong_chain" });
  await expect(verifyDeployment(hash, address, artifact)).rejects.toMatchObject({ code: "wrong_deployment" });
  rpc.getTransactionReceipt.mockResolvedValueOnce({ ...receipt, to: sender });
  await expect(verifyDeployment(hash, sender, artifact)).rejects.toMatchObject({ code: "wrong_deployment" });
  rpc.getTransaction.mockResolvedValueOnce({ input: "0x" });
  await expect(verifyDeployment(hash, sender, artifact)).rejects.toMatchObject({ code: "wrong_bytecode" });
  rpc.getCode.mockResolvedValueOnce("0x");
  await expect(verifyDeployment(hash, sender, artifact)).rejects.toMatchObject({ code: "wrong_bytecode" });
  expect(configuredEscrow()).toBeNull();
});
