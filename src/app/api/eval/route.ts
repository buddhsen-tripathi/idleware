import { requireWallet } from "@/lib/server/auth";
import { deleteRun, listRuns, saveRun } from "@/lib/server/evaluation";
import { handler, json, readJson } from "@/lib/server/http";

export const GET = handler(async () => {
  return json({ runs: listRuns(await requireWallet()) });
});

export const POST = handler(async (req: Request) => {
  const owner = await requireWallet();
  const body = await readJson(req, 50_000);
  return json({ id: saveRun(owner, body) }, 201);
});

export const DELETE = handler(async (req: Request) => {
  const owner = await requireWallet();
  const id = new URL(req.url).searchParams.get("id");
  if (id) deleteRun(owner, id);
  return json({ ok: true });
});
