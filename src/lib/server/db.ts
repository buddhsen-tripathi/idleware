import "server-only";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS nonces (
  nonce TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
  wallet TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  backend TEXT NOT NULL CHECK (backend IN ('cpu','gpu')),
  cold_start_ms INTEGER NOT NULL,
  warm_rate REAL NOT NULL,
  qualify_min_cosine REAL NOT NULL,
  qualified_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  adapter TEXT
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  chain_job_id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  status TEXT NOT NULL,
  compute TEXT NOT NULL,
  providers_json TEXT NOT NULL,
  unit_price_wei TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  deadline_minutes INTEGER NOT NULL,
  manifest_hash TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  funded_at INTEGER,
  deadline_at INTEGER,
  fund_tx TEXT,
  completed_at INTEGER,
  first_lease_at INTEGER,
  receipt_json TEXT,
  receipt_hash TEXT,
  settle_counts_json TEXT,
  settle_tx TEXT,
  settled_at INTEGER,
  refund_tx TEXT,
  refunded_at INTEGER,
  purged_at INTEGER,
  retries INTEGER NOT NULL DEFAULT 0,
  late_rejections INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(owner);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
CREATE TABLE IF NOT EXISTS rows (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  row_id TEXT NOT NULL,
  title TEXT,
  text TEXT,
  tokens INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  quarantine_count INTEGER NOT NULL DEFAULT 0,
  excluded_provider TEXT,
  lease_id TEXT,
  vector BLOB,
  computed_by TEXT,
  backend TEXT,
  accepted_at INTEGER,
  PRIMARY KEY (job_id, row_id),
  UNIQUE (job_id, position)
);
CREATE INDEX IF NOT EXISTS rows_pending ON rows(job_id, status, position);
CREATE TABLE IF NOT EXISTS leases (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  device_id TEXT NOT NULL,
  backend TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  row_ids_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  submitted_at INTEGER,
  reviewed_at INTEGER,
  compute_ms INTEGER,
  vectors BLOB,
  reason TEXT,
  sample_row_id TEXT,
  sample_cosine REAL
);
CREATE INDEX IF NOT EXISTS leases_provider ON leases(provider, status);
CREATE INDEX IF NOT EXISTS leases_job ON leases(job_id, status);
CREATE TABLE IF NOT EXISTS row_credits (
  job_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  credited_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, row_id)
);
CREATE TABLE IF NOT EXISTS escrow_deployments (
  chain_id INTEGER PRIMARY KEY,
  address TEXT NOT NULL,
  tx_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chain_events (
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  kind TEXT NOT NULL,
  job_id TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE TABLE IF NOT EXISTS eval_runs (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  job_id TEXT,
  owner TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  completion_ms INTEGER NOT NULL,
  cold_start_ms INTEGER,
  retries INTEGER NOT NULL DEFAULT 0,
  queries_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

const globalForDb = globalThis as unknown as { __idlewareDb?: Database.Database };

export function openDatabase(file: string): Database.Database {
  if (file !== ":memory:") mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA);
  return db;
}

export function db(): Database.Database {
  if (!globalForDb.__idlewareDb) {
    globalForDb.__idlewareDb = openDatabase(process.env.DATABASE_PATH ?? "./var/idleware.db");
  }
  return globalForDb.__idlewareDb;
}

/** Test hook: swap in an isolated database. */
export function setDatabaseForTests(instance: Database.Database) {
  globalForDb.__idlewareDb = instance;
}

export function toBlob(v: ArrayLike<number>): Buffer {
  const f = Float32Array.from(v);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

export function fromBlob(b: Uint8Array, offset = 0, count?: number): number[] {
  const n = count ?? (b.byteLength - offset * 4) / 4;
  const copy = new Uint8Array(b.subarray(offset * 4, offset * 4 + n * 4));
  return Array.from(new Float32Array(copy.buffer, 0, n));
}
