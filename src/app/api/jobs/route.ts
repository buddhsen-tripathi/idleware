import { escrowAddress, publicChainId, type ComputeMode } from "@/lib/config";
import { requireWallet } from "@/lib/server/auth";
import { HttpError, handler, json, readJson } from "@/lib/server/http";
import { createDraft, listJobs, validateRowsShape } from "@/lib/server/jobs";
import { countTokens } from "@/lib/server/model";

/** Validate rows and settings; return a draft ID, manifest hash and exact quote. */
export const POST = handler(async (req: Request) => {
  const owner = await requireWallet();
  const escrow = escrowAddress();
  if (!escrow) throw new HttpError(503, "no_escrow", "NEXT_PUBLIC_ESCROW_ADDRESS is not configured");
  const body = await readJson<Record<string, unknown>>(req, 4_000_000);
  const rows = validateRowsShape(body.rows);
  let limit: bigint;
  try {
    limit = BigInt(String(body.spendingLimitWei ?? ""));
  } catch {
    throw new HttpError(400, "bad_limit", "spendingLimitWei must be an integer string");
  }
  const tokenCounts = await countTokens(rows.map((r) => r.text));
  const draft = createDraft(
    {
      rows,
      compute: body.compute as ComputeMode,
      providers: body.providers as string[],
      deadlineMinutes: Number(body.deadlineMinutes),
      spendingLimitWei: limit,
      label: typeof body.label === "string" ? body.label.trim() : undefined,
    },
    { owner, chainId: publicChainId(), escrow, tokenCounts },
  );
  return json({ ...draft, escrow, chainId: publicChainId() }, 201);
});

export const GET = handler(async () => {
  const owner = await requireWallet();
  return json({ jobs: listJobs(owner) });
});
