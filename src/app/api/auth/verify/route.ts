import { cookies } from "next/headers";
import type { Hex } from "viem";
import { SESSION_COOKIE, createSession, expectedDomain, verifyLogin } from "@/lib/server/auth";
import { HttpError, handler, json, readJson, requireString } from "@/lib/server/http";

export const POST = handler(async (req: Request) => {
  const body = await readJson<{ message?: unknown; signature?: unknown }>(req, 10_000);
  const message = requireString(body.message, "message", 4000);
  const signature = requireString(body.signature, "signature", 300);
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) throw new HttpError(400, "bad_signature", "Malformed signature");
  const wallet = await verifyLogin({ message, signature: signature as Hex, domain: expectedDomain(req) });
  const { token, expiresAt } = createSession(wallet);
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(expiresAt),
  });
  return json({ wallet, expiresAt });
});
