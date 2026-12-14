import { beforeEach, expect, it } from "vitest";
import { db, openDatabase, setDatabaseForTests } from "@/lib/server/db";
import { deleteRun, listRuns, saveRun } from "@/lib/server/evaluation";
import presets from "../public/data/eval-queries.json";

const owner = "requester";
const other = "other";
const query = presets[0].query;
const run = {
  label: "baseline",
  kind: "local",
  completionMs: 25,
  queries: [
    { query, hits: 2, found: false, top: ["private-id"], text: "private passage" },
    { query: "private search", hits: 1 },
  ],
};

beforeEach(() => {
  setDatabaseForTests(openDatabase(":memory:"));
});

it("saves only preset scores, without row IDs, custom queries or local job references", () => {
  saveRun(owner, { ...run, jobId: "private-id" });
  const stored = db().prepare("SELECT job_id, queries_json FROM eval_runs").get();
  expect(stored).toEqual({ job_id: null, queries_json: JSON.stringify([{ query, hits: 2, found: true }]) });
});

it("filters historical data and scopes result access and deletion to the owner", () => {
  const id = saveRun(owner, run);
  db().prepare("UPDATE eval_runs SET queries_json = ?").run(JSON.stringify(run.queries));
  expect(listRuns(other)).toEqual([]);
  deleteRun(other, id);
  expect(listRuns(owner)[0].queries).toEqual([{ query, hits: 2, found: true }]);
  deleteRun(owner, id);
  expect(listRuns(owner)).toEqual([]);
});
