import { issueNonce } from "@/lib/server/auth";
import { handler, json } from "@/lib/server/http";

export const POST = handler(async () => json({ nonce: issueNonce() }));
