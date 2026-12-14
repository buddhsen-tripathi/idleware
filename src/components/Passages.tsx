"use client";

import { useRef, useState } from "react";
import { Check, FileSpreadsheet, FileText, FlaskConical, Info, LoaderCircle, Type, X } from "lucide-react";
import { tokenCounter } from "@/lib/client/embedder";
import { errorMessage } from "@/lib/client/wallet";
import { MAX_ROWS, MAX_TOKENS } from "@/lib/config";
import { FLAG_LABEL, applyTokenCounts, parseCsv, parsePasted, type FlaggedRow, type ParseResult } from "@/lib/input";
import { Button, Notice } from "./ui";

export function Passages({ onChange }: { onChange: (rows: FlaggedRow[], valid: boolean) => void }) {
  const [mode, setMode] = useState<"csv" | "paste">("csv");
  const [pasted, setPasted] = useState("");
  const [source, setSource] = useState("");
  const [rows, setRows] = useState<FlaggedRow[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  const [counting, setCounting] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  function update(next: FlaggedRow[], problems: string[] = []) {
    setRows(next);
    setErrors(problems);
    onChange(next, !!next.length && !problems.length && next.every((r) => !r.flags.length));
  }

  function clear() {
    requestId.current++;
    setCounting(false);
    setSource("");
    update([]);
  }

  async function ingest(name: string, read: () => Promise<ParseResult>) {
    const request = ++requestId.current;
    setCounting(true);
    setSource(name);
    update([]);
    try {
      const result = await read();
      if (requestId.current !== request) return;
      if (result.errors.length) return update(result.rows, result.errors);
      const counts = await tokenCounter().tokenCounts(result.rows.map((r) => r.text));
      if (requestId.current === request) update(applyTokenCounts(result.rows, counts));
    } catch (err) {
      if (requestId.current === request) update([], [errorMessage(err)]);
    } finally {
      if (requestId.current === request) setCounting(false);
    }
  }

  const upload = (file: File) => ingest(file.name, async () => parseCsv(await file.text()));
  const flagged = rows.filter((r) => r.flags.length);
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="segments" role="group" aria-label="Input format">
          <button
            aria-pressed={mode === "csv"}
            onClick={() => {
              if (mode !== "csv") {
                clear();
                setMode("csv");
              }
            }}
          >
            <FileSpreadsheet size={15} />
            CSV
          </button>
          <button
            aria-pressed={mode === "paste"}
            onClick={() => {
              if (mode !== "paste") {
                clear();
                setMode("paste");
              }
            }}
          >
            <Type size={15} />
            Paste text
          </button>
        </div>
        <button
          className="inline-flex items-center gap-1.5 rounded-md px-1 py-2 text-[13px] font-medium text-accent hover:underline"
          onClick={() => {
            setMode("csv");
            ingest("sample-courses.csv", async () => {
              const res = await fetch("/data/sample-courses.csv");
              if (!res.ok) throw new Error("Could not load the sample.");
              return parseCsv(await res.text());
            });
          }}
        >
          <FlaskConical size={15} />
          Use sample
        </button>
      </div>
      {source ? (
        <div className="flex items-center gap-3 rounded-xl border border-line px-4 py-4">
          <FileText size={21} className="text-accent" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{source}</p>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted" role="status">
              {counting ? (
                <>
                  <LoaderCircle size={14} className="animate-spin" />
                  Checking passages…
                </>
              ) : errors.length ? (
                "Check input"
              ) : flagged.length ? (
                `${flagged.length} of ${rows.length} flagged`
              ) : (
                <>
                  <Check size={14} className="text-good" />
                  {rows.length} {rows.length === 1 ? "passage" : "passages"} · ≤ {MAX_TOKENS} tokens each
                </>
              )}
            </p>
          </div>
          {flagged.length > 0 && !errors.length && (
            <Button
              variant="secondary"
              onClick={() => {
                const kept = rows.filter((r) => !r.flags.length).map((r, position) => ({ ...r, position }));
                if (kept.length) update(kept);
                else clear();
              }}
            >
              Remove flagged
            </Button>
          )}
          <button className="icon-button" onClick={clear} aria-label="Remove input">
            <X size={16} />
          </button>
        </div>
      ) : mode === "csv" ? (
        <>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".csv,text/csv"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload(file);
              e.target.value = "";
            }}
          />
          <button
            className={`dropzone group flex min-h-44 [&>span]:pointer-events-none w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-4 py-6 transition-colors hover:border-accent/70 hover:bg-accent/5 ${drag ? "border-accent bg-accent/5" : "border-zinc-300 bg-[#fbfbfd]"}`}
            onClick={() => picker.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              const file = e.dataTransfer.files[0];
              if (file) upload(file);
            }}
          >
            <span
              className="pointer-events-none relative mb-2 flex h-14 w-20 items-center justify-center"
              aria-hidden="true"
            >
              <span className="absolute left-2 h-10 w-8 -rotate-18 rounded-md border border-indigo-200 bg-indigo-100 transition-transform group-hover:-rotate-25" />
              <span className="absolute right-2 h-10 w-8 rotate-18 rounded-md border border-indigo-200 bg-indigo-100 transition-transform group-hover:rotate-25" />
              <span className="relative -top-1 rounded-lg border border-zinc-200 bg-white p-2.5 text-accent shadow-sm">
                <FileSpreadsheet size={25} />
              </span>
            </span>
            <span className="font-medium">
              Drop a CSV here or <span className="text-accent">browse</span>
            </span>
            <span className="text-balance text-xs text-muted">
              Up to {MAX_ROWS.toLocaleString("en-US")} rows · <code>id</code> and <code>text</code> required ·{" "}
              <code>title</code> optional
            </span>
          </button>
        </>
      ) : (
        <div className="flex flex-col items-end gap-2">
          <textarea
            aria-label="Passages"
            className="field min-h-32 py-3"
            placeholder="One English passage per line"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
          />
          <Button
            variant="secondary"
            disabled={!pasted.trim()}
            onClick={() => ingest("Pasted text", async () => parsePasted(pasted))}
          >
            Use text
          </Button>
        </div>
      )}
      {errors.map((e) => (
        <Notice key={e} tone="bad">
          {e}
        </Notice>
      ))}
      {flagged.length > 0 && !errors.length && (
        <div className="max-h-48 overflow-auto">
          <table className="w-full text-xs">
            <thead>
              <tr>
                <th>Row</th>
                <th>ID</th>
                <th>Problem</th>
                <th>Tokens</th>
              </tr>
            </thead>
            <tbody>
              {flagged.map((r) => (
                <tr key={r.position} className="border-t border-line">
                  <td>{r.position + 1}</td>
                  <td className="mono">{r.id || "–"}</td>
                  <td>{r.flags.map((f) => FLAG_LABEL[f]).join(", ")}</td>
                  <td>{r.tokens ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="flex gap-1.5 text-[13px] text-muted">
        <Info size={14} className="mt-0.5" />
        Public text only. The coordinator and selected providers can read your passages.
      </p>
    </section>
  );
}
