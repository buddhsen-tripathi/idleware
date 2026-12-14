import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { getAddress, keccak256, parseEther, toHex, zeroAddress, type Address, type Hex } from "viem";

const UNIT = parseEther("0.000001");
const jobId = (s: string): Hex => keccak256(toHex(s));
const MANIFEST = keccak256(toHex("manifest"));

async function deployFixture() {
  const [requester, p1, p2, stranger] = await hre.viem.getWalletClients();
  const escrow = await hre.viem.deployContract("EmbeddingEscrow");
  const publicClient = await hre.viem.getPublicClient();
  const as = (wallet: typeof requester) =>
    hre.viem.getContractAt("EmbeddingEscrow", escrow.address, { client: { wallet } });
  return { escrow, publicClient, requester, p1, p2, stranger, as };
}

async function fundedFixture() {
  const f = await deployFixture();
  const id = jobId("job-500");
  await f.escrow.write.fundJob(
    [id, [f.p1.account.address, f.p2.account.address], 500, UNIT, MANIFEST, 600n],
    { value: 500n * UNIT },
  );
  return { ...f, id };
}

describe("EmbeddingEscrow", () => {
  describe("fundJob", () => {
    it("records the job and emits JobFunded", async () => {
      const { escrow, id, requester, p1, p2, publicClient } = await loadFixture(fundedFixture);
      const [req, providers, rows, unit, deposit, manifest, deadline, status] = await escrow.read.getJob([id]);
      expect(req).to.equal(getAddress(requester.account.address));
      expect(providers).to.deep.equal([getAddress(p1.account.address), getAddress(p2.account.address)]);
      expect(rows).to.equal(500);
      expect(unit).to.equal(UNIT);
      expect(deposit).to.equal(parseEther("0.0005"));
      expect(manifest).to.equal(MANIFEST);
      expect(status).to.equal(1);
      const block = await publicClient.getBlock();
      expect(deadline).to.equal(block.timestamp + 600n);
      const events = await escrow.getEvents.JobFunded({}, { fromBlock: 0n });
      expect(events).to.have.length(1);
      expect(events[0].args.jobId).to.equal(id);
    });

    it("requires the exact deposit", async () => {
      const { escrow, p1 } = await loadFixture(deployFixture);
      const args = [jobId("x"), [p1.account.address], 10, UNIT, MANIFEST, 600n] as const;
      await expect(escrow.write.fundJob(args, { value: 10n * UNIT - 1n })).to.be.rejectedWith("BadDeposit");
      await expect(escrow.write.fundJob(args, { value: 10n * UNIT + 1n })).to.be.rejectedWith("BadDeposit");
    });

    it("rejects bad provider sets, row counts, prices and durations", async () => {
      const { escrow, p1, p2 } = await loadFixture(deployFixture);
      const a = p1.account.address;
      const b = p2.account.address;
      const fund = (providers: Address[], rows: number, unit: bigint, dur: bigint) =>
        escrow.write.fundJob([jobId("y"), providers, rows, unit, MANIFEST, dur], { value: BigInt(rows) * unit });
      await expect(fund([], 1, UNIT, 600n)).to.be.rejectedWith("BadProviders");
      await expect(fund([a, a], 1, UNIT, 600n)).to.be.rejectedWith("BadProviders");
      await expect(fund([a, b, a], 1, UNIT, 600n)).to.be.rejectedWith("BadProviders");
      await expect(fund([zeroAddress], 1, UNIT, 600n)).to.be.rejectedWith("BadProviders");
      await expect(fund([a], 0, UNIT, 600n)).to.be.rejectedWith("BadRowCount");
      await expect(fund([a], 1001, UNIT, 600n)).to.be.rejectedWith("BadRowCount");
      await expect(fund([a], 1, 0n, 600n)).to.be.rejectedWith("BadUnitPrice");
      await expect(fund([a], 1, UNIT, 900n)).to.be.rejectedWith("BadDuration");
    });

    it("cannot fund the same job twice", async () => {
      const { escrow, id, p1 } = await loadFixture(fundedFixture);
      await expect(
        escrow.write.fundJob([id, [p1.account.address], 1, UNIT, MANIFEST, 600n], { value: UNIT }),
      ).to.be.rejectedWith("JobExists");
    });
  });

  describe("settle", () => {
    it("credits providers and returns the remainder (spec example)", async () => {
      const { escrow, id, requester, p1, p2 } = await loadFixture(fundedFixture);
      await escrow.write.settle([id, [300, 180], keccak256(toHex("receipt"))]);
      expect(await escrow.read.credits([p1.account.address])).to.equal(parseEther("0.0003"));
      expect(await escrow.read.credits([p2.account.address])).to.equal(parseEther("0.00018"));
      expect(await escrow.read.credits([requester.account.address])).to.equal(parseEther("0.00002"));
      const [, , , , , , , status] = await escrow.read.getJob([id]);
      expect(status).to.equal(2);
      const events = await escrow.getEvents.JobSettled({}, { fromBlock: 0n });
      expect(events[0].args.paidToProviders).to.equal(parseEther("0.00048"));
      expect(events[0].args.returnedToRequester).to.equal(parseEther("0.00002"));
    });

    it("only the requester may settle", async () => {
      const { id, as, p1 } = await loadFixture(fundedFixture);
      const escrowAsP1 = await as(p1);
      await expect(escrowAsP1.write.settle([id, [500, 0], MANIFEST])).to.be.rejectedWith("NotRequester");
    });

    it("caps the accepted sum at the funded row count", async () => {
      const { escrow, id } = await loadFixture(fundedFixture);
      await expect(escrow.write.settle([id, [300, 201], MANIFEST])).to.be.rejectedWith("BadCounts");
      await expect(escrow.write.settle([id, [500], MANIFEST])).to.be.rejectedWith("BadCounts");
      await escrow.write.settle([id, [300, 200], MANIFEST]);
    });

    it("settles once", async () => {
      const { escrow, id } = await loadFixture(fundedFixture);
      await escrow.write.settle([id, [1, 1], MANIFEST]);
      await expect(escrow.write.settle([id, [1, 1], MANIFEST])).to.be.rejectedWith("JobNotOpen");
      await expect(escrow.write.refundExpired([id])).to.be.rejectedWith("JobNotOpen");
    });

    it("cannot settle at or after the deadline", async () => {
      const { escrow, id } = await loadFixture(fundedFixture);
      const [, , , , , , deadline] = await escrow.read.getJob([id]);
      await time.setNextBlockTimestamp(deadline);
      await expect(escrow.write.settle([id, [1, 1], MANIFEST])).to.be.rejectedWith("Expired");
    });

    it("cannot settle an unknown job", async () => {
      const { escrow } = await loadFixture(fundedFixture);
      await expect(escrow.write.settle([jobId("nope"), [1], MANIFEST])).to.be.rejectedWith("JobNotOpen");
    });
  });

  describe("refundExpired", () => {
    it("cannot refund before the deadline", async () => {
      const { escrow, id } = await loadFixture(fundedFixture);
      await expect(escrow.write.refundExpired([id])).to.be.rejectedWith("NotExpired");
    });

    it("anyone can close an expired job and the requester gets the full deposit", async () => {
      const { id, as, stranger, requester, escrow } = await loadFixture(fundedFixture);
      const [, , , , , , deadline] = await escrow.read.getJob([id]);
      await time.setNextBlockTimestamp(deadline);
      const escrowAsStranger = await as(stranger);
      await escrowAsStranger.write.refundExpired([id]);
      expect(await escrow.read.credits([requester.account.address])).to.equal(parseEther("0.0005"));
      expect(await escrow.read.credits([stranger.account.address])).to.equal(0n);
      await expect(escrowAsStranger.write.refundExpired([id])).to.be.rejectedWith("JobNotOpen");
      await expect(escrow.write.settle([id, [1, 1], MANIFEST])).to.be.rejectedWith("JobNotOpen");
      const events = await escrow.getEvents.JobRefunded({}, { fromBlock: 0n });
      expect(events[0].args.amount).to.equal(parseEther("0.0005"));
    });
  });

  describe("withdraw", () => {
    it("pays out once and rejects repeated withdrawal", async () => {
      const { escrow, id, as, p1, publicClient } = await loadFixture(fundedFixture);
      await escrow.write.settle([id, [300, 180], MANIFEST]);
      const escrowAsP1 = await as(p1);
      const before = await publicClient.getBalance({ address: p1.account.address });
      const hash = await escrowAsP1.write.withdraw();
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const gas = receipt.gasUsed * receipt.effectiveGasPrice;
      const after = await publicClient.getBalance({ address: p1.account.address });
      expect(after - before + gas).to.equal(parseEther("0.0003"));
      expect(await escrow.read.credits([p1.account.address])).to.equal(0n);
      await expect(escrowAsP1.write.withdraw()).to.be.rejectedWith("NothingToWithdraw");
      const events = await escrow.getEvents.Withdrawn({}, { fromBlock: 0n });
      expect(events[0].args.amount).to.equal(parseEther("0.0003"));
    });

    it("blocks reentry during withdrawal", async () => {
      const { escrow, p1 } = await loadFixture(deployFixture);
      const attacker = await hre.viem.deployContract("ReentrantRequester", [escrow.address]);
      const id = jobId("reenter");
      await attacker.write.fund([id, [p1.account.address], 10, UNIT], { value: 10n * UNIT });
      await attacker.write.settle([id, [4]]);
      expect(await escrow.read.credits([attacker.address])).to.equal(6n * UNIT);
      await attacker.write.withdraw();
      expect(await attacker.read.reentryAttempts()).to.equal(1n);
      expect(await attacker.read.reentrySucceeded()).to.equal(false);
      expect(await escrow.read.credits([attacker.address])).to.equal(0n);
    });

    it("reverts when the transfer fails and keeps the credit", async () => {
      const { escrow, p1 } = await loadFixture(deployFixture);
      const rejecting = await hre.viem.deployContract("RejectingRequester", [escrow.address]);
      const id = jobId("reject");
      await rejecting.write.fund([id, [p1.account.address], 10, UNIT], { value: 10n * UNIT });
      await rejecting.write.settle([id, [0]]);
      await expect(rejecting.write.withdraw()).to.be.rejectedWith("TransferFailed");
      expect(await escrow.read.credits([rejecting.address])).to.equal(10n * UNIT);
    });
  });
});
