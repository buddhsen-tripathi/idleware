import { cookies } from "next/headers";
import { SESSION_COOKIE, destroySession } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";

export const POST = handler(async () => {
  const store = await cookies();
  destroySession(store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  return json({ ok: true });
});
