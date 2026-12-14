import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { getAddress, verifyMessage, type Hex } from "viem";
import { generateSiweNonce, parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { publicChainId } from "../config";
import { db } from "./db";
import { HttpError } from "./http";

export const SESSION_COOKIE = "iw_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const NONCE_TTL_MS = 5 * 60 * 1000;
/** Login messages may not claim validity longer than this. */
const MAX_MESSAGE_TTL_MS = 10 * 60 * 1000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function issueNonce(now = Date.now()): string {
  const nonce = generateSiweNonce();
  const d = db();
  d.prepare("DELETE FROM nonces WHERE expires_at < ?").run(now);
  d.prepare("INSERT INTO nonces (nonce, expires_at) VALUES (?, ?)").run(nonce, now + NONCE_TTL_MS);
  return nonce;
}

/** The site (RFC 3986 authority) a login challenge must be bound to. */
export function expectedDomain(req: Request): string {
  return process.env.PUBLIC_HOST ?? req.headers.get("host") ?? "";
}

/**
 * Verify an EIP-4361 login: bound to this site, the configured chain, a fresh
 * single-use nonce and an expiry. Returns the checksummed wallet.
 */
export async function verifyLogin(
  params: { message: string; signature: Hex; domain: string },
  now = Date.now(),
): Promise<`0x${string}`> {
  const fields = parseSiweMessage(params.message);
  if (!fields.address || !fields.nonce || !fields.expirationTime) {
    throw new HttpError(400, "bad_login", "Login message must include address, nonce and expiration time");
  }
  const expiry = fields.expirationTime.getTime();
  if (expiry - now > MAX_MESSAGE_TTL_MS) throw new HttpError(400, "bad_login", "Login message expiry too far ahead");

  const valid = validateSiweMessage({
    message: fields,
    domain: params.domain,
    chainId: publicChainId(),
    nonce: fields.nonce,
    time: new Date(now),
  });
  if (!valid) throw new HttpError(401, "bad_login", "Login message is not valid for this site, chain or time");

  // Consume the nonce atomically: it must exist, be unused and unexpired.
  const consumed = db()
    .prepare("UPDATE nonces SET used = 1 WHERE nonce = ? AND used = 0 AND expires_at >= ?")
    .run(fields.nonce, now);
  if (consumed.changes !== 1) throw new HttpError(401, "bad_nonce", "Login challenge expired or already used");

  const ok = await verifyMessage({ address: fields.address, message: params.message, signature: params.signature });
  if (!ok) throw new HttpError(401, "bad_signature", "Signature does not match the wallet");
  return getAddress(fields.address);
}

export function createSession(wallet: string, now = Date.now()): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString("hex");
  const expiresAt = now + SESSION_TTL_MS;
  const d = db();
  d.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  d.prepare("INSERT INTO sessions (id, wallet, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    sha256(token),
    wallet.toLowerCase(),
    now,
    expiresAt,
  );
  return { token, expiresAt };
}

export function sessionWallet(token: string | undefined, now = Date.now()): string | null {
  if (!token) return null;
  const row = db().prepare("SELECT wallet, expires_at FROM sessions WHERE id = ?").get(sha256(token)) as
    | { wallet: string; expires_at: number }
    | undefined;
  if (!row || row.expires_at < now) return null;
  return row.wallet;
}

export function destroySession(token: string | undefined) {
  if (token) db().prepare("DELETE FROM sessions WHERE id = ?").run(sha256(token));
}

/** Lower-case wallet address of the signed-in user, or 401. */
export async function requireWallet(): Promise<string> {
  const store = await cookies();
  const wallet = sessionWallet(store.get(SESSION_COOKIE)?.value);
  if (!wallet) throw new HttpError(401, "unauthenticated", "Sign in with your wallet first");
  return wallet;
}

export async function currentWallet(): Promise<string | null> {
  const store = await cookies();
  return sessionWallet(store.get(SESSION_COOKIE)?.value);
}
