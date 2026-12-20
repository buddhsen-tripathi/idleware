import { beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { BATCH_SIZE, LEASE_TTL_MS, RETENTION_MS, UNIT_PRICE_WEI } from "@/lib/config";
import { db, openDatabase, setDatabaseForTests } from "@/lib/server/db";
import { HttpError } from "@/lib/server/http";
import { createSession, issueNonce, verifyLogin } from "@/lib/server/auth";
import {
  applyFunding,
  createDraft,
  getJob,
  prepareSettlement,
  markClosedFromChain,
  type JobRow,
} from "@/lib/server/jobs";
import { saveRun } from "@/lib/server/evaluation";
import { jobOutput, jobView, listJobs } from "@/lib/server/job-queries";
import { purgeExpiredData } from "@/lib/server/retention";
import { qualify } from "@/lib/server/providers";
import { leaseBatch, recordReview, renewLease, submitResult } from "@/lib/server/scheduler";
import { finishSpotChecks, runSpotChecks } from "@/lib/server/spot-check";
import { QUALIFICATION_PASSAGES } from "@/lib/qualification";

const REQ = "0x1111111111111111111111111111111111111111";
const P1 = "0x2222222222222222222222222222222222222222";
const P2 = "0x3333333333333333333333333333333333333333";
const ESCROW = "0x4444444444444444444444444444444444444444";
const T0 = 1_800_000_000_000;

function unit(seed: number): number[] {
  const v = Array.from({ length: 384 }, (_, i) => Math.sin(seed * 31 + i * 7.3));
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}
const REFERENCE = QUALIFICATION_PASSAGES.map((_, i) => unit(i + 1));

function qualifyProvider(wallet: string, backend: "cpu" | "gpu", now = T0) {
  return qualify(wallet, { deviceId: `dev-${wallet}`, backend, coldStartMs: 1500, warmRate: 40, vectors: REFERENCE }, REFERENCE, now);
}

function rows(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `r${i}`, text: `passage number ${i}` }));
}

function draft(n: number, providers: string[], compute: "auto" | "cpu" | "gpu" = "auto", limit = 10n ** 18n) {
  return createDraft(
    { rows: rows(n), compute, providers, deadlineMinutes: 10, spendingLimitWei: limit },
    { owner: REQ, chainId: 11155111, escrow: ESCROW, tokenCounts: Array(n).fill(10), now: T0 },
  );
}

function fund(id: string, tx = "0xaa", logIndex = 0): JobRow {
  const job = getJob(id)!;
  const blockTime = BigInt(T0 / 1000);
  return applyFunding(
    job,
    REQ,
    {
      jobId: job.chain_job_id,
      requester: REQ,
      providers: JSON.parse(job.providers_json),
      rowCount: job.row_count,
      unitPrice: UNIT_PRICE_WEI,
      manifestHash: job.manifest_hash,
      deadline: blockTime + 600n,
      deposit: BigInt(job.row_count) * UNIT_PRICE_WEI,
    },
    { hash: tx, logIndex, blockTime },
    T0,
  );
}

function expectHttp(fn: () => unknown, status: number, code?: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(HttpError);
    expect((e as HttpError).status).toBe(status);
    if (code) expect((e as HttpError).code).toBe(code);
    return e as HttpError;
  }
  throw new Error(`expected HTTP ${status}`);
}

function vectorsFor(lease: { rows: { rowId: string }[] }, seed = 100) {
  return lease.rows.map((r, i) => ({ rowId: r.rowId, vector: unit(seed + i) }));
}

beforeEach(() => {
  setDatabaseForTests(openDatabase(":memory:"));
  delete process.env.CLASS_POOL;
});

describe("provider qualification", () => {
  it("marks a device ready only when the test batch matches the reference", () => {
    const res = qualifyProvider(P1, "gpu");
    expect(res.provider).toEqual({ wallet: P1, backend: "gpu", ready: true, coldStartMs: 1500, warmRate: 40 });
    const wrong = REFERENCE.map((_, i) => unit(i + 50));
    expectHttp(
      () => qualify(P2, { deviceId: "d", backend: "cpu", coldStartMs: 1, warmRate: 1, vectors: wrong }, REFERENCE, T0),
      422,
      "qualification_failed",
    );
  });

  it("enforces the class pool", () => {
    process.env.CLASS_POOL = P1;
    qualifyProvider(P1, "cpu");
    expectHttp(() => qualifyProvider(P2, "cpu"), 403, "not_in_pool");
  });
});

describe("drafts and funding", () => {
  beforeEach(() => {
    qualifyProvider(P1, "gpu");
    qualifyProvider(P2, "cpu");
  });

  it("limits job history and evaluation references to the requester", () => {
    const { id } = draft(4, [P1]);
    const run = { kind: "job", label: "remote", jobId: id, completionMs: 10 };
    expect(listJobs(P1)).toEqual([]);
    expectHttp(() => saveRun(P1, run), 404);
    expect(saveRun(REQ, run)).toBeTruthy();
    expect(listJobs(REQ)).toMatchObject([{ id, counts: { pending: 4, accepted: 0 } }]);
  });

  it("quotes the fixed unit price and rejects a quote over the spending limit", () => {
    const d = draft(500, [P1, P2]);
    expect(d.quoteWei).toBe("500000000000000");
    expectHttp(() => draft(500, [P1], "auto", 499n * UNIT_PRICE_WEI), 422, "over_limit");
  });

  it("flags too-long, empty and duplicate rows", () => {
    expectHttp(
      () =>
        createDraft(
          { rows: rows(2), compute: "auto", providers: [P1], deadlineMinutes: 10, spendingLimitWei: 10n ** 18n },
          { owner: REQ, chainId: 11155111, escrow: ESCROW, tokenCounts: [10, 257], now: T0 },
        ),
      422,
      "flagged_rows",
    );
    expectHttp(
      () =>
        createDraft(
          { rows: [{ id: "a", text: "x" }, { id: "a", text: "" }], compute: "auto", providers: [P1], deadlineMinutes: 10, spendingLimitWei: 1n },
          { owner: REQ, chainId: 11155111, escrow: ESCROW, tokenCounts: [1, 1], now: T0 },
        ),
      422,
      "flagged_rows",
    );
  });

  it("restricts providers to the compute mode and readiness", () => {
    expectHttp(() => draft(5, [P2], "gpu"), 409, "provider_mismatch");
    expectHttp(() => draft(5, [P1, P1]), 400, "bad_providers");
    expectHttp(
      () =>
        createDraft(
          { rows: rows(1), compute: "auto", providers: [P1], deadlineMinutes: 10, spendingLimitWei: 10n ** 18n },
          { owner: REQ, chainId: 11155111, escrow: ESCROW, tokenCounts: [1], now: T0 + 60_000 },
        ),
      409,
      "provider_not_ready",
    );
  });

  it("verifies the funding event and rejects reuse", () => {
    const a = draft(3, [P1]);
    const b = draft(3, [P1]);
    expect(fund(a.id, "0xabc", 1).status).toBe("funded");
    expectHttp(() => fund(a.id, "0xdef"), 409, "already_funded");
    expectHttp(() => fund(b.id, "0xabc", 1), 409, "event_reused");
    const job = getJob(b.id)!;
    expectHttp(
      () =>
        applyFunding(
          job,
          REQ,
          {
            jobId: job.chain_job_id,
            requester: REQ,
            providers: [P1],
            rowCount: 3,
            unitPrice: UNIT_PRICE_WEI,
            manifestHash: job.manifest_hash,
            deadline: BigInt(T0 / 1000) + 600n,
            deposit: 3n * UNIT_PRICE_WEI - 1n,
          },
          { hash: "0x99", logIndex: 0, blockTime: BigInt(T0 / 1000) },
          T0,
        ),
      422,
      "event_mismatch",
    );
  });
});

describe("leasing, recovery and review", () => {
  beforeEach(() => {
    qualifyProvider(P1, "gpu");
    qualifyProvider(P2, "cpu");
  });

  it("leases up to 16 rows, one active batch per provider", () => {
    const d = draft(40, [P1, P2]);
    fund(d.id);
    const l1 = leaseBatch(P1, `dev-${P1}`, T0 + 1000);
    expect(l1.lease?.rows).toHaveLength(BATCH_SIZE);
    expectHttp(() => leaseBatch(P1, `dev-${P1}`, T0 + 1500), 409, "active_batch");
    const l2 = leaseBatch(P2, `dev-${P2}`, T0 + 1500);
    expect(l2.lease?.rows[0].rowId).toBe("r16");
    expectHttp(() => leaseBatch(P1, "other-device", T0 + 1500), 409, "device_mismatch");
  });

  it("requeues an abandoned lease and rejects the late result", () => {
    const d = draft(16, [P1, P2]);
    fund(d.id);
    const first = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    // Renewal keeps it alive.
    renewLease(P1, first.leaseId, first.token, T0 + 15_000);
    // Tab closes: no more renewals. Another provider picks the rows up after expiry.
    const later = T0 + 15_000 + LEASE_TTL_MS + 1;
    qualifyProvider(P2, "cpu", later);
    const second = leaseBatch(P2, `dev-${P2}`, later).lease!;
    expect(second.rows.map((r) => r.rowId)).toEqual(first.rows.map((r) => r.rowId));
    expectHttp(() => submitResult(P1, { leaseId: first.leaseId, token: first.token, results: vectorsFor(first) }, later + 10), 410, "lease_gone");
    const v = jobView(getJob(d.id)!, later + 10);
    expect(v.retries).toBe(1);
    expect(v.lateRejections).toBe(1);
  });

  it("rejects wrong tokens, missing/repeated ids, non-finite values and bad norms", () => {
    const d = draft(16, [P1, P2]);
    fund(d.id);
    const l = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    expectHttp(() => submitResult(P1, { leaseId: l.leaseId, token: "nope", results: [] }, T0 + 2000), 403);
    expectHttp(() => submitResult(P2, { leaseId: l.leaseId, token: l.token, results: [] }, T0 + 2000), 403);
    const bad = vectorsFor(l);
    bad[1] = { ...bad[0] }; // repeated id, one missing
    bad[2] = { rowId: bad[2].rowId, vector: bad[2].vector.map((x, i) => (i === 0 ? NaN : x)) };
    bad[3] = { rowId: bad[3].rowId, vector: bad[3].vector.map((x) => x * 1.5) };
    const err = expectHttp(() => submitResult(P1, { leaseId: l.leaseId, token: l.token, results: bad }, T0 + 2000), 422, "invalid_result");
    const problems = (err.details as { problems: string[] }).problems.join(" | ");
    expect(problems).toContain("repeated row");
    expect(problems).toContain("missing row");
    expect(problems).toContain("non_finite");
    expect(problems).toContain("norm");
    // Rows go back to the queue, steered to the other provider.
    expect(leaseBatch(P1, `dev-${P1}`, T0 + 3000).lease).toBeNull();
    expect(leaseBatch(P2, `dev-${P2}`, T0 + 3000).lease?.rows).toHaveLength(16);
  });

  it("credits a batch once after a passing spot check", () => {
    const d = draft(20, [P1, P2]);
    fund(d.id);
    const l = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    submitResult(P1, { leaseId: l.leaseId, token: l.token, results: vectorsFor(l) }, T0 + 2000);
    expect(recordReview({ leaseId: l.leaseId, sampledRowId: "r3", cosine: 0.9995 }, T0 + 3000).verdict).toBe("accepted");
    expectHttp(() => recordReview({ leaseId: l.leaseId, sampledRowId: "r3", cosine: 1 }, T0 + 3000), 409);
    const v = jobView(getJob(d.id)!, T0 + 3000);
    expect(v.counts.accepted).toBe(16);
    expect(listJobs(REQ)[0].counts).toEqual(v.counts);
    expect(db().prepare("SELECT vectors FROM leases WHERE id=?").get(l.leaseId)).toEqual({ vectors: null });
    expect(v.providers.find((p) => p.wallet === P1.toLowerCase())?.accepted).toBe(16);
  });

  it("quarantines a failing batch and retries it once on another device", () => {
    const d = draft(16, [P1, P2]);
    fund(d.id);
    const l = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    submitResult(P1, { leaseId: l.leaseId, token: l.token, results: vectorsFor(l) }, T0 + 2000);
    expect(recordReview({ leaseId: l.leaseId, sampledRowId: "r0", cosine: 0.5 }, T0 + 3000).verdict).toBe("quarantined");
    expect(leaseBatch(P1, `dev-${P1}`, T0 + 4000).lease).toBeNull();
    const retry = leaseBatch(P2, `dev-${P2}`, T0 + 4000).lease!;
    expect(retry.rows).toHaveLength(16);
    submitResult(P2, { leaseId: retry.leaseId, token: retry.token, results: vectorsFor(retry) }, T0 + 5000);
    recordReview({ leaseId: retry.leaseId, sampledRowId: "r0", cosine: 0.1 }, T0 + 6000);
    expect(db().prepare("SELECT vectors FROM leases WHERE id=?").get(l.leaseId)).toEqual({ vectors: null });
    const v = jobView(getJob(d.id)!, T0 + 6000);
    expect(v.counts.failed).toBe(16);
    expect(v.quarantined).toBe(2);
    expect(v.complete).toBe(true);
  });

  it("shows waiting for GPU when a GPU-only job loses its GPU", () => {
    const d = draft(4, [P1], "gpu");
    fund(d.id);
    expect(jobView(getJob(d.id)!, T0 + 1000).waitingFor).toBeNull();
    const v = jobView(getJob(d.id)!, T0 + 45_000);
    expect(v.waitingFor).toBe("GPU");
    expect(v.compute).toBe("gpu");
  });

  it("produces ordered output, marks missing rows and builds the settlement receipt", () => {
    const d = draft(20, [P1, P2]);
    fund(d.id);
    const a = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    const b = leaseBatch(P2, `dev-${P2}`, T0 + 1000).lease!;
    submitResult(P2, { leaseId: b.leaseId, token: b.token, results: vectorsFor(b, 300) }, T0 + 2000);
    recordReview({ leaseId: b.leaseId, sampledRowId: b.rows[0].rowId, cosine: 0.999 }, T0 + 2500);
    const out = jobOutput(getJob(d.id)!, false);
    expect(out.rows.map((r) => r.id)).toEqual(rows(20).map((r) => r.id));
    expect(out.missingCount).toBe(16);
    expect(out.rows[16].vector?.[0]).toBeCloseTo(unit(300)[0], 5);
    expect(out.rows[0].status).toBe("missing");

    const receipt = prepareSettlement(getJob(d.id)!, T0 + 3000);
    expect(receipt.counts).toEqual([0, 4]);
    expect(getJob(d.id)!.status).toBe("settling");
    // In-flight batch was cancelled and its result is rejected.
    expectHttp(() => submitResult(P1, { leaseId: a.leaseId, token: a.token, results: vectorsFor(a) }, T0 + 3500), 410);
    expect(prepareSettlement(getJob(d.id)!, T0 + 4000).receiptHash).toBe(receipt.receiptHash);
  });

  it("keeps the original purge time when a refund is confirmed late", () => {
    const job = fund(draft(4, [P1]).id);
    const deadline = job.deadline_at!;
    markClosedFromChain(job, "refunded", deadline + 60_000);
    expect(jobView(getJob(job.id)!).purgeAt).toBe(deadline + RETENTION_MS);
    expect(purgeExpiredData(deadline + RETENTION_MS).purged).toBe(1);
  });

  it("discards unreviewed batches when the job data expires", () => {
    const d = draft(4, [P1]);
    const job = fund(d.id);
    const lease = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    submitResult(P1, { leaseId: lease.leaseId, token: lease.token, results: vectorsFor(lease) }, T0 + 2000);
    expect(jobView(getJob(d.id)!, T0 + 2000).counts.review).toBe(4);
    purgeExpiredData(job.deadline_at! + RETENTION_MS);
    expect(db().prepare("SELECT vectors FROM leases WHERE id=?").get(lease.leaseId)).toEqual({ vectors: null });
  });

  it("stops work at the deadline and purges server copies 24 hours after closure", () => {
    const d = draft(4, [P1]);
    fund(d.id);
    const l = leaseBatch(P1, `dev-${P1}`, T0 + 1000).lease!;
    const afterDeadline = T0 + 600_000;
    expectHttp(() => submitResult(P1, { leaseId: l.leaseId, token: l.token, results: vectorsFor(l) }, afterDeadline), 410);
    expect(purgeExpiredData(afterDeadline + RETENTION_MS - 1).purged).toBe(0);
    expect(purgeExpiredData(afterDeadline + RETENTION_MS).purged).toBe(1);
    expectHttp(() => jobOutput(getJob(d.id)!, true), 410, "purged");
  });
});

describe("coordinator spot checks", () => {
  const clock = () => T0 + 3000;
  /** The honest answer for `vectorsFor`: row i of the first batch is unit(100 + i). */
  const honest = async (texts: string[]) => texts.map((t) => unit(100 + Number(t.split(" ").pop())));

  beforeEach(() => {
    qualifyProvider(P1, "gpu");
    qualifyProvider(P2, "cpu");
  });

  function submit(wallet: string, seed = 100) {
    const l = leaseBatch(wallet, `dev-${wallet}`, T0 + 1000).lease!;
    submitResult(wallet, { leaseId: l.leaseId, token: l.token, results: vectorsFor(l, seed) }, T0 + 2000);
    return l;
  }

  it("checks every submitted batch without the requester and reports the verdicts", async () => {
    const d = draft(20, [P1, P2]);
    fund(d.id);
    submit(P1);
    submit(P2, 116);
    expect(jobOutput(getJob(d.id)!, false).missingCount).toBe(20); // nothing is released before the check
    await runSpotChecks(honest, clock);
    const v = jobView(getJob(d.id)!, T0 + 3000);
    expect(v.counts.accepted).toBe(20);
    expect(v.complete).toBe(true);
    expect(v.checks).toHaveLength(2);
    for (const c of v.checks) {
      expect(c.verdict).toBe("accepted");
      expect(c.cosine).toBeCloseTo(1, 5);
    }
  });

  it("quarantines a wrong batch and accepts the other provider's retry", async () => {
    const d = draft(16, [P1, P2]);
    fund(d.id);
    submit(P1, 500);
    await runSpotChecks(honest, clock);
    expect(jobView(getJob(d.id)!, T0 + 3000)).toMatchObject({ quarantined: 1, counts: { pending: 16, accepted: 0 } });
    submit(P2);
    await runSpotChecks(honest, clock);
    const v = jobView(getJob(d.id)!, T0 + 3000);
    expect(v.providers.map((p) => p.accepted)).toEqual([0, 16]);
  });

  it("keeps batches in review when the model fails, then retries", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const d = draft(4, [P1]);
      fund(d.id);
      submit(P1);
      let calls = 0;
      const flaky = async (texts: string[]) => {
        if (calls++ === 0) throw new Error("model unavailable");
        return honest(texts);
      };
      await runSpotChecks(flaky, clock);
      expect(jobView(getJob(d.id)!, T0 + 3000).counts.review).toBe(4);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(jobView(getJob(d.id)!, T0 + 3000).counts.accepted).toBe(4);
    } finally {
      vi.useRealTimers();
      error.mockRestore();
    }
  });

  it("checks submitted work before settlement so it is paid", async () => {
    const d = draft(20, [P1, P2]);
    fund(d.id);
    submit(P1);
    await expect(
      finishSpotChecks(d.id, async () => { throw new Error("model unavailable"); }, clock),
    ).rejects.toMatchObject({ status: 503, code: "checks_unfinished" });
    expect(getJob(d.id)!.status).toBe("funded");
    await finishSpotChecks(d.id, honest, clock);
    expect(prepareSettlement(getJob(d.id)!, T0 + 3000).counts).toEqual([16, 0]);
  });

  it("credits once when settlement and the queue check the same batch", async () => {
    const d = draft(16, [P1]);
    fund(d.id);
    submit(P1);
    await Promise.all([runSpotChecks(honest, clock), finishSpotChecks(d.id, honest, clock)]);
    const v = jobView(getJob(d.id)!, T0 + 3000);
    expect(v.providers[0].accepted).toBe(16);
    expect(v.checks).toHaveLength(1);
  });

  it("drops a check that finishes after the deadline", async () => {
    const d = draft(4, [P1]);
    fund(d.id);
    submit(P1);
    let now = T0 + 3000;
    await runSpotChecks(async (texts) => {
      now = T0 + 600_000;
      return honest(texts);
    }, () => now);
    expect(jobView(getJob(d.id)!, now).counts).toMatchObject({ review: 4, accepted: 0 });
  });
});

describe("wallet login", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  async function signed(over: Partial<Parameters<typeof createSiweMessage>[0]> = {}) {
    const nonce = issueNonce();
    const message = createSiweMessage({
      domain: "localhost:3000",
      address: account.address,
      chainId: 11155111,
      nonce,
      uri: "http://localhost:3000",
      version: "1",
      issuedAt: new Date(),
      expirationTime: new Date(Date.now() + 5 * 60_000),
      ...over,
    });
    return { message, signature: await account.signMessage({ message }) };
  }

  it("clears expired login data without waiting for another login", () => {
    const session = createSession(REQ, T0);
    issueNonce(T0);
    purgeExpiredData(session.expiresAt + 1);
    expect(db().prepare("SELECT id FROM sessions").all()).toEqual([]);
    expect(db().prepare("SELECT nonce FROM nonces").all()).toEqual([]);
  });

  it("accepts a fresh challenge once", async () => {
    const s = await signed();
    expect((await verifyLogin({ ...s, domain: "localhost:3000" })).toLowerCase()).toBe(account.address.toLowerCase());
    await expect(verifyLogin({ ...s, domain: "localhost:3000" })).rejects.toMatchObject({ code: "bad_nonce" });
  });

  it("rejects another site, chain, expired or missing expiry", async () => {
    await expect(verifyLogin({ ...(await signed()), domain: "evil.example" })).rejects.toMatchObject({ code: "bad_login" });
    await expect(verifyLogin({ ...(await signed({ chainId: 1 })), domain: "localhost:3000" })).rejects.toMatchObject({ code: "bad_login" });
    await expect(
      verifyLogin({ ...(await signed({ expirationTime: new Date(Date.now() - 1000) })), domain: "localhost:3000" }),
    ).rejects.toMatchObject({ code: "bad_login" });
    await expect(verifyLogin({ ...(await signed({ expirationTime: undefined })), domain: "localhost:3000" })).rejects.toMatchObject({
      code: "bad_login",
    });
  });

  it("rejects a signature from another wallet", async () => {
    const s = await signed();
    const other = privateKeyToAccount(generatePrivateKey());
    const signature = await other.signMessage({ message: s.message });
    await expect(verifyLogin({ message: s.message, signature, domain: "localhost:3000" })).rejects.toMatchObject({
      code: "bad_signature",
    });
  });
});
