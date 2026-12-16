import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { escrowAbi } from "@/lib/escrowAbi";
import { db, openDatabase, setDatabaseForTests } from "@/lib/server/db";
import { requireOwnedJob } from "@/lib/server/jobs";
import { recordClosure, reconcileEscrow } from "@/lib/server/settlement";

const rpc = vi.hoisted(() => ({
  getChainId: vi.fn(),
  getTransactionReceipt: vi.fn(),
  getBlockNumber: vi.fn(),
  getBlock: vi.fn(),
  readContract: vi.fn(),
  getContractEvents: vi.fn(),
}));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createPublicClient: () => rpc,
}));

const escrow = "0x1111111111111111111111111111111111111111";
const router = "0x2222222222222222222222222222222222222222";
const jobId = `0x${"ab".repeat(32)}` as Hex;
const hash = `0x${"cd".repeat(32)}` as Hex;
const fundHash = `0x${"ef".repeat(32)}` as Hex;
const receiptHash = `0x${"aa".repeat(32)}` as Hex;
const job = () => requireOwnedJob("demo", "owner");

function settlementLog(address: string, id = jobId) {
  return {
    address, logIndex: 1,
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "JobSettled", args: { jobId: id } }),
    data: encodeAbiParameters(
      [{ type: "uint32[]" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint256" }],
      [[60], receiptHash, 60n, 0n],
    ),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_ESCROW_ADDRESS", escrow);
  vi.stubEnv("NEXT_PUBLIC_CHAIN_ID", "11155111");
  vi.stubEnv("MIN_CONFIRMATIONS", "1");
  setDatabaseForTests(openDatabase(":memory:"));
  db().prepare(
    `INSERT INTO jobs (id, chain_job_id, owner, status, compute, providers_json, unit_price_wei,
      row_count, deadline_minutes, manifest_hash, created_at, fund_tx, deadline_at)
     VALUES ('demo', ?, 'owner', 'settling', 'auto', '[]', '1', 60, 10, 'manifest', 0, ?, ?)`,
  ).run(jobId, fundHash, Date.now() + 600_000);
  rpc.getChainId.mockResolvedValue(11155111);
  rpc.getBlockNumber.mockResolvedValue(20n);
  rpc.getBlock.mockResolvedValue({ timestamp: 1234n });
  rpc.readContract.mockResolvedValue([null, [], 60, 1n, 60n, null, 0n, 2]);
  rpc.getContractEvents.mockResolvedValue([{ args: { jobId }, transactionHash: hash }]);
  rpc.getTransactionReceipt.mockImplementation(async ({ hash: tx }) => tx === fundHash
    ? { blockNumber: 10n }
    : { blockNumber: 19n, status: "success", to: router, logs: [settlementLog(escrow)] });
});

afterEach(() => vi.unstubAllEnvs());

it("recovers a routed settlement before expiry and tolerates a concurrent wallet callback", async () => {
  const snapshot = job();
  const settled = await reconcileEscrow(snapshot);
  expect(settled).toMatchObject({
    status: "settled", settle_tx: hash, receipt_hash: receiptHash, settle_counts_json: "[60]", settled_at: 1234000,
  });
  expect(await recordClosure(snapshot, "JobSettled", hash)).toEqual(settled);
  expect(db().prepare("SELECT count(*) AS n FROM chain_events").get()).toEqual({ n: 1 });
});

it("rejects lookalike logs from a different contract even when the outer target is escrow", async () => {
  rpc.getTransactionReceipt.mockResolvedValue({ to: escrow, status: "success", logs: [settlementLog(router)] });
  await expect(recordClosure(job(), "JobSettled", hash)).rejects.toMatchObject({ code: "wrong_contract" });
  expect(job().status).toBe("settling");
});

it("requires the correct job and emitter on the same event", async () => {
  rpc.getTransactionReceipt.mockResolvedValue({
    blockNumber: 19n, to: router, status: "success", logs: [settlementLog(router), settlementLog(escrow, receiptHash)],
  });
  await expect(recordClosure(job(), "JobSettled", hash)).rejects.toMatchObject({ code: "no_event" });
  expect(job().status).toBe("settling");
});

it("does not record unconfirmed or reverted transactions", async () => {
  vi.stubEnv("MIN_CONFIRMATIONS", "3");
  await expect(recordClosure(job(), "JobSettled", hash)).rejects.toMatchObject({ code: "not_confirmed" });
  rpc.getTransactionReceipt.mockResolvedValueOnce({ status: "reverted" });
  await expect(recordClosure(job(), "JobSettled", hash)).rejects.toMatchObject({ code: "tx_failed" });
  expect(job().status).toBe("settling");
});

it("leaves open jobs alone when no settlement was mined", async () => {
  rpc.readContract.mockResolvedValue([null, [], 60, 1n, 60n, null, 0n, 1]);
  expect((await reconcileEscrow(job())).status).toBe("settling");
  expect(rpc.getContractEvents).not.toHaveBeenCalled();
});

it("recovers a confirmed refund independently of settlement", async () => {
  rpc.readContract.mockResolvedValue([null, [], 60, 1n, 60n, null, 0n, 3]);
  const log = {
    address: escrow, logIndex: 2,
    topics: encodeEventTopics({ abi: escrowAbi, eventName: "JobRefunded", args: { jobId, caller: router } }),
    data: encodeAbiParameters([{ type: "uint256" }], [60n]),
  };
  rpc.getTransactionReceipt.mockResolvedValueOnce({ blockNumber: 10n })
    .mockResolvedValueOnce({ blockNumber: 19n, status: "success", to: escrow, logs: [log] });
  expect(await reconcileEscrow(job())).toMatchObject({ status: "refunded", refund_tx: hash, settle_tx: null });
  expect(rpc.getContractEvents).toHaveBeenCalledWith(expect.objectContaining({ eventName: "JobRefunded" }));
});
