import Papa from "papaparse";
import { MAX_ROWS, MAX_TOKENS, MIN_ROWS } from "./config";

export interface InputRow {
  id: string;
  text: string;
  title?: string;
}

export type RowFlag = "empty" | "duplicate_id" | "missing_id" | "too_long";

export interface FlaggedRow extends InputRow {
  position: number;
  flags: RowFlag[];
  tokens?: number;
}

export interface ParseResult {
  rows: FlaggedRow[];
  errors: string[];
}

/** One passage per non-blank line. IDs are generated from the line order. */
export function parsePasted(text: string): ParseResult {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  const rows = lines.map((line, i) => ({ id: `p${i + 1}`, text: line, position: i, flags: [] as RowFlag[] }));
  return { rows, errors: countErrors(rows.length) };
}

/** CSV with a header containing `id` and `text` columns (optional `title`). */
export function parseCsv(csv: string): ParseResult {
  const parsed = Papa.parse<Record<string, string>>(csv.replace(/^﻿/, ""), {
    header: true,
    skipEmptyLines: false,
    transformHeader: (h) => h.trim().toLowerCase(),
  });
  const errors: string[] = [];
  const fields = parsed.meta.fields ?? [];
  if (!fields.includes("id") || !fields.includes("text")) {
    return { rows: [], errors: ["CSV needs a header row with `id` and `text` columns."] };
  }
  const data = parsed.data;
  // Papa returns a trailing empty record for a final newline; drop fully blank trailing records.
  while (data.length && Object.values(data[data.length - 1]).every((v) => !v || !String(v).trim())) data.pop();

  const seen = new Map<string, number>();
  const rows: FlaggedRow[] = data.map((r, position) => {
    const id = (r.id ?? "").trim();
    const text = (r.text ?? "").trim();
    const title = (r.title ?? "").trim() || undefined;
    const flags: RowFlag[] = [];
    if (!id) flags.push("missing_id");
    if (!text) flags.push("empty");
    if (id) seen.set(id, (seen.get(id) ?? 0) + 1);
    return { id, text, title, position, flags };
  });
  for (const row of rows) if (row.id && (seen.get(row.id) ?? 0) > 1) row.flags.push("duplicate_id");
  errors.push(...countErrors(rows.length));
  return { rows, errors };
}

function countErrors(n: number): string[] {
  if (n < MIN_ROWS) return ["Add at least one passage."];
  if (n > MAX_ROWS) return [`At most ${MAX_ROWS} passages per job (got ${n}).`];
  return [];
}

/** Apply token counts (from the model tokenizer, special tokens included). */
export function applyTokenCounts(rows: FlaggedRow[], counts: number[]): FlaggedRow[] {
  return rows.map((r, i) => {
    const tokens = counts[i];
    const flags: RowFlag[] = r.flags.filter((f) => f !== "too_long");
    if (tokens > MAX_TOKENS) flags.push("too_long");
    return { ...r, tokens, flags };
  });
}

export const FLAG_LABEL: Record<RowFlag, string> = {
  empty: "Empty text",
  duplicate_id: "Duplicate id",
  missing_id: "Missing id",
  too_long: `Over ${MAX_TOKENS} tokens`,
};
