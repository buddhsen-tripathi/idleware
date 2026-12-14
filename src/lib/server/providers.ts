import "server-only";
import { COSINE_THRESHOLD, READY_WINDOW_MS, type Backend, type ComputeMode } from "../config";
import { QUALIFICATION_PASSAGES } from "../qualification";
import { checkVector, cosine } from "../vectors";
import { db } from "./db";
import { HttpError } from "./http";

export interface ProviderRow {
  wallet: string;
  device_id: string;
  backend: Backend;
  cold_start_ms: number;
  warm_rate: number;
  qualify_min_cosine: number;
  qualified_at: number;
  last_seen: number;
  paused: number;
  adapter: string | null;
}

export interface ProviderView {
  wallet: string;
  backend: Backend;
  warmRate: number;
  coldStartMs: number;
  ready: boolean;
  paused: boolean;
  lastSeen: number;
}

export function classPool(): Set<string> | null {
  const raw = (process.env.CLASS_POOL ?? "").trim();
  if (!raw) return null;
  return new Set(raw.split(",").map((a) => a.trim().toLowerCase()).filter(Boolean));
}

export function inClassPool(wallet: string): boolean {
  const pool = classPool();
  return !pool || pool.has(wallet.toLowerCase());
}

export function isReady(p: ProviderRow, now = Date.now()): boolean {
  return !p.paused && now - p.last_seen <= READY_WINDOW_MS && inClassPool(p.wallet);
}

export function view(p: ProviderRow, now = Date.now()): ProviderView {
  return {
    wallet: p.wallet,
    backend: p.backend,
    warmRate: p.warm_rate,
    coldStartMs: p.cold_start_ms,
    ready: isReady(p, now),
    paused: !!p.paused,
    lastSeen: p.last_seen,
  };
}

export function getProvider(wallet: string): ProviderRow | undefined {
  return db().prepare("SELECT * FROM providers WHERE wallet = ?").get(wallet.toLowerCase()) as ProviderRow | undefined;
}

export function matchesCompute(backend: Backend, compute: ComputeMode): boolean {
  return compute === "auto" || compute === backend;
}

export function readyProviders(compute: ComputeMode = "auto", now = Date.now()): ProviderView[] {
  const rows = db().prepare("SELECT * FROM providers ORDER BY warm_rate DESC").all() as ProviderRow[];
  return rows.filter((p) => isReady(p, now) && matchesCompute(p.backend, compute)).map((p) => view(p, now));
}

export interface QualifyInput {
  deviceId: string;
  backend: Backend;
  coldStartMs: number;
  warmRate: number;
  vectors: number[][];
  adapter?: string;
}

/**
 * A device is ready only after its known test batch matches the coordinator's
 * CPU reference by cosine similarity.
 */
export function qualify(wallet: string, input: QualifyInput, reference: number[][], now = Date.now()) {
  if (!inClassPool(wallet)) throw new HttpError(403, "not_in_pool", "This wallet is not in the class provider pool");
  if (input.backend !== "cpu" && input.backend !== "gpu") throw new HttpError(400, "bad_backend", "backend must be cpu or gpu");
  if (!Array.isArray(input.vectors) || input.vectors.length !== QUALIFICATION_PASSAGES.length) {
    throw new HttpError(400, "bad_vectors", `Expected ${QUALIFICATION_PASSAGES.length} test vectors`);
  }
  const rate = Number(input.warmRate);
  const cold = Number(input.coldStartMs);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 100_000) throw new HttpError(400, "bad_rate", "warmRate out of range");
  if (!Number.isFinite(cold) || cold < 0 || cold > 3_600_000) throw new HttpError(400, "bad_cold_start", "coldStartMs out of range");

  let minCos = 1;
  input.vectors.forEach((v, i) => {
    const problem = checkVector(v);
    if (problem) throw new HttpError(422, "qualification_failed", `Test vector ${i} failed: ${problem}`);
    minCos = Math.min(minCos, cosine(v, reference[i]));
  });
  if (minCos < COSINE_THRESHOLD) {
    throw new HttpError(422, "qualification_failed", `Test batch similarity ${minCos.toFixed(4)} is below ${COSINE_THRESHOLD}`, {
      minCosine: minCos,
    });
  }

  db()
    .prepare(
      `INSERT INTO providers (wallet, device_id, backend, cold_start_ms, warm_rate, qualify_min_cosine, qualified_at, last_seen, paused, adapter)
       VALUES (@wallet, @device_id, @backend, @cold, @rate, @minCos, @now, @now, 0, @adapter)
       ON CONFLICT(wallet) DO UPDATE SET device_id=@device_id, backend=@backend, cold_start_ms=@cold, warm_rate=@rate,
         qualify_min_cosine=@minCos, qualified_at=@now, last_seen=@now, paused=0, adapter=@adapter`,
    )
    .run({
      wallet: wallet.toLowerCase(),
      device_id: input.deviceId,
      backend: input.backend,
      cold: Math.round(cold),
      rate,
      minCos,
      now,
      adapter: input.adapter?.slice(0, 200) ?? null,
    });
  return { minCosine: minCos, provider: view(getProvider(wallet)!, now) };
}

export function requireDevice(wallet: string, deviceId: unknown): ProviderRow {
  const p = getProvider(wallet);
  if (!p) throw new HttpError(403, "not_qualified", "Run Start Sharing to qualify this device first");
  if (typeof deviceId !== "string" || p.device_id !== deviceId) {
    throw new HttpError(409, "device_mismatch", "This wallet is qualified on a different device or tab. Requalify to switch.");
  }
  if (!inClassPool(wallet)) throw new HttpError(403, "not_in_pool", "This wallet is not in the class provider pool");
  return p;
}

export function heartbeat(wallet: string, deviceId: unknown, paused: boolean, now = Date.now()) {
  const p = requireDevice(wallet, deviceId);
  db().prepare("UPDATE providers SET last_seen = ?, paused = ? WHERE wallet = ?").run(now, paused ? 1 : 0, p.wallet);
  return view({ ...p, last_seen: now, paused: paused ? 1 : 0 }, now);
}

export function goOffline(wallet: string, deviceId: unknown) {
  const p = requireDevice(wallet, deviceId);
  db().prepare("UPDATE providers SET last_seen = 0 WHERE wallet = ?").run(p.wallet);
}
