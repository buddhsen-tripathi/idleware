"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { parseEther, type Address, type Hex } from "viem";
import { Credits } from "@/components/Credits";
import { RequireSession } from "@/components/WalletButton";
import { useSession } from "@/components/Session";
import { Badge, Button, Card, Notice, ms, short } from "@/components/ui";
import { ApiError, api } from "@/lib/client/api";
import { confirmFunding } from "@/lib/client/jobs";
import { tokenCounter } from "@/lib/client/embedder";
import { errorMessage, escrow } from "@/lib/client/wallet";
import { COMPUTE_MODES, DEADLINE_MINUTES, MAX_ROWS, MAX_TOKENS, UNIT_PRICE_WEI, formatEth, type ComputeMode } from "@/lib/config";
import { FLAG_LABEL, applyTokenCounts, parseCsv, parsePasted, type FlaggedRow } from "@/lib/input";

interface ProviderInfo {
  wallet: string;
  backend: "cpu" | "gpu";
  warmRate: number;
  coldStartMs: number;
}

interface Draft {
  id: string;
  chainJobId: Hex;
  manifestHash: Hex;
  quoteWei: string;
  unitPriceWei: string;
  rowCount: number;
  providers: string[];
  durationSeconds: number;
}

interface JobSummary {
  id: string;
  status: string;
  label: string | null;
  rowCount: number;
  createdAt: number;
  deadlineAt: number | null;
  counts: { accepted: number; failed: number };
}

const COMPUTE_LABEL: Record<ComputeMode, string> = { auto: "Auto (CPU + GPU)", cpu: "CPU only", gpu: "GPU only" };

export default function RequesterPage() {
  return (
    <RequireSession>
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <NewJob />
        <div className="space-y-5">
          <JobList />
          <Credits />
        </div>
      </div>
    </RequireSession>
  );
}

function NewJob() {
  const router = useRouter();
  const { wallet } = useSession();
  const [ack, setAck] = useState(false);
  const [mode, setMode] = useState<"paste" | "csv">("csv");
  const [pasted, setPasted] = useState("");
  const [rows, setRows] = useState<FlaggedRow[]>([]);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [counting, setCounting] = useState(false);
  const [compute, setCompute] = useState<ComputeMode>("auto");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [counts, setCounts] = useState<Record<ComputeMode, number>>({ auto: 0, cpu: 0, gpu: 0 });
  const [selected, setSelected] = useState<string[]>([]);
  const [limitEth, setLimitEth] = useState("0.001");
  const [deadline, setDeadline] = useState<number>(20);
  const [label, setLabel] = useState("");
  const [riskAck, setRiskAck] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Ready providers, refreshed every 5 s.
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const r = await api<{ providers: ProviderInfo[]; counts: Record<ComputeMode, number> }>(`/api/providers?compute=${compute}`);
        if (stop) return;
        setProviders(r.providers);
        setCounts(r.counts);
      } catch {
        /* keep last */
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [compute]);

  // Drop selections that are no longer eligible for the chosen compute mode.
  useEffect(() => {
    setSelected((s) => s.filter((w) => providers.some((p) => p.wallet === w)));
  }, [providers]);

  const ingest = useCallback(async (result: { rows: FlaggedRow[]; errors: string[] }) => {
    setRows(result.rows);
    setParseErrors(result.errors);
    if (!result.rows.length || result.rows.length > MAX_ROWS) return;
    setCounting(true);
    try {
      const counts = await tokenCounter().tokenCounts(result.rows.map((r) => r.text));
      setRows(applyTokenCounts(result.rows, counts));
    } catch (err) {
      setParseErrors((e) => [...e, `Could not load the tokenizer: ${errorMessage(err)}`]);
    } finally {
      setCounting(false);
    }
  }, []);

  const flagged = rows.filter((r) => r.flags.length > 0);
  const quoteWei = BigInt(rows.length) * UNIT_PRICE_WEI;
  let limitWei: bigint | null = null;
  try {
    limitWei = parseEther(limitEth || "0");
  } catch {
    limitWei = null;
  }
  const overLimit = limitWei !== null && quoteWei > limitWei;
  const ready =
    ack && rows.length > 0 && !parseErrors.length && !flagged.length && !counting && selected.length >= 1 && limitWei !== null && !overLimit && riskAck;

  const toggleProvider = (w: string) =>
    setSelected((s) => (s.includes(w) ? s.filter((x) => x !== w) : s.length >= 2 ? [s[1], w] : [...s, w]));

  const submit = async () => {
    if (!wallet || limitWei === null) return;
    setBusy(true);
    setError(null);
    let draft: Draft | null = null;
    try {
      setStatus("Validating rows and creating draft…");
      draft = await api<Draft>("/api/jobs", {
        body: {
          rows: rows.map((r) => ({ id: r.id, text: r.text, title: r.title })),
          compute,
          providers: selected,
          deadlineMinutes: deadline,
          spendingLimitWei: limitWei.toString(),
          label: label || undefined,
        },
      });
      setStatus(`Draft ${draft.id.slice(0, 8)} created. Confirm the deposit of ${formatEth(BigInt(draft.quoteWei))} test ETH in MetaMask…`);
      const txHash = await escrow.fundJob(wallet as Address, {
        jobId: draft.chainJobId,
        providers: draft.providers as Address[],
        rowCount: draft.rowCount,
        unitPrice: BigInt(draft.unitPriceWei),
        manifestHash: draft.manifestHash,
        durationSeconds: draft.durationSeconds,
      });
      setStatus("Deposit confirmed. Verifying the funding event…");
      await confirmFunding(draft.id, txHash);
      router.push(`/requester/${draft.id}`);
    } catch (err) {
      const msg = err instanceof ApiError && err.code === "flagged_rows" ? "Some rows were flagged by the server tokenizer." : errorMessage(err);
      setError(draft ? `${msg} The draft is saved; you can retry funding from its page.` : msg);
      if (draft) setStatus(null);
      if (err instanceof ApiError && err.code === "flagged_rows") {
        const problems = (err.details as { problems?: { position: number; flag: string }[] })?.problems ?? [];
        setRows((rs) =>
          rs.map((r) => {
            const p = problems.filter((x) => x.position === r.position).map((x) => x.flag as FlaggedRow["flags"][number]);
            return p.length ? { ...r, flags: Array.from(new Set([...r.flags, ...p])) } : r;
          }),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">New embedding job</h1>

      <Card title="1 · Input">
        <label className="mb-3 flex items-start gap-2 rounded-md bg-warn/5 p-3 text-sm">
          <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>
            <strong>Public text only.</strong> The coordinator and the providers you choose can read every passage. Text and
            vectors stay off-chain and out of logs; server copies are deleted 24 hours after the job closes, but a provider
            may keep a copy.
          </span>
        </label>
        <fieldset disabled={!ack} className="space-y-3 disabled:opacity-50">
          <div className="flex gap-2 text-sm">
            <Button variant={mode === "csv" ? "primary" : "secondary"} onClick={() => setMode("csv")}>Upload CSV</Button>
            <Button variant={mode === "paste" ? "primary" : "secondary"} onClick={() => setMode("paste")}>Paste text</Button>
            <Button
              variant="ghost"
              onClick={async () => {
                setMode("csv");
                const text = await (await fetch("/data/sample-courses.csv")).text();
                ingest(parseCsv(text));
              }}
            >
              Load sample courses
            </Button>
          </div>
          {mode === "csv" ? (
            <div className="text-sm">
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) ingest(parseCsv(await f.text()));
                }}
              />
              <p className="mt-1 text-xs text-black/55">Header row with unique <code>id</code> and <code>text</code> columns. An optional <code>title</code> column is shown in search results.</p>
            </div>
          ) : (
            <div>
              <textarea
                className="h-40 w-full rounded-md border border-black/15 p-2 text-sm"
                placeholder="One passage per line (blank lines are ignored)"
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
              />
              <Button variant="secondary" onClick={() => ingest(parsePasted(pasted))}>Use these passages</Button>
            </div>
          )}
        </fieldset>

        {(rows.length > 0 || parseErrors.length > 0) && (
          <div className="mt-4 space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent">{rows.length} passages</Badge>
              {counting ? <Badge>counting tokens…</Badge> : flagged.length ? <Badge tone="bad">{flagged.length} flagged</Badge> : rows.length ? <Badge tone="good">all rows OK (≤ {MAX_TOKENS} tokens)</Badge> : null}
              {flagged.length > 0 && (
                <Button variant="secondary" onClick={() => setRows(rows.filter((r) => !r.flags.length).map((r, i) => ({ ...r, position: i })))}>
                  Remove flagged rows
                </Button>
              )}
            </div>
            {parseErrors.map((e) => (
              <Notice key={e} tone="bad">{e}</Notice>
            ))}
            {flagged.length > 0 && (
              <div className="max-h-48 overflow-auto rounded border border-black/10">
                <table className="w-full text-xs">
                  <thead className="bg-black/5 text-left"><tr><th className="p-1.5">Row</th><th>id</th><th>Problem</th><th>Tokens</th></tr></thead>
                  <tbody>
                    {flagged.slice(0, 200).map((r) => (
                      <tr key={r.position} className="border-t border-black/5">
                        <td className="p-1.5">{r.position + 1}</td>
                        <td className="mono">{r.id || "–"}</td>
                        <td>{r.flags.map((f) => FLAG_LABEL[f]).join(", ")}</td>
                        <td>{r.tokens ?? "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title="2 · Compute and providers">
        <div className="mb-3 flex flex-wrap gap-2">
          {COMPUTE_MODES.map((c) => (
            <label key={c} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${compute === c ? "border-accent bg-accent/5" : "border-black/15"}`}>
              <input type="radio" name="compute" checked={compute === c} onChange={() => setCompute(c)} />
              {COMPUTE_LABEL[c]}
              <Badge tone={counts[c] ? "good" : "neutral"}>{counts[c]} ready</Badge>
            </label>
          ))}
        </div>
        <p className="mb-2 text-xs text-black/55">Choose one or two ready wallets. The selection is frozen when you fund.</p>
        {providers.length === 0 ? (
          <Notice tone="warn">No eligible providers are ready. Ask a classmate to open the Provider view and click Start Sharing.</Notice>
        ) : (
          <div className="divide-y divide-black/5 rounded border border-black/10">
            {providers.map((p) => (
              <label key={p.wallet} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                <input type="checkbox" checked={selected.includes(p.wallet)} onChange={() => toggleProvider(p.wallet)} />
                <span className="mono">{short(p.wallet)}</span>
                <Badge tone={p.backend === "gpu" ? "accent" : "neutral"}>{p.backend.toUpperCase()}</Badge>
                <span className="ml-auto text-black/65">warm-up rate <strong>{p.warmRate.toFixed(1)}</strong> texts/s · cold start {ms(p.coldStartMs)}</span>
              </label>
            ))}
          </div>
        )}
      </Card>

      <Card title="3 · Budget and deadline">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2 text-sm">
            <div>Fixed rate: <strong className="mono">{formatEth(UNIT_PRICE_WEI)}</strong> test ETH per accepted text</div>
            <div>Total deposit: <strong className="mono">{formatEth(quoteWei)}</strong> test ETH for {rows.length} texts <span className="text-black/50">(gas is separate)</span></div>
            <label className="block">
              <span className="text-black/65">Your spending limit (test ETH)</span>
              <input className="mono mt-1 w-full rounded-md border border-black/15 px-2 py-1" value={limitEth} onChange={(e) => setLimitEth(e.target.value)} />
            </label>
            {limitWei === null && <Notice tone="bad">Enter a valid ETH amount.</Notice>}
            {overLimit && <Notice tone="bad">The quote is above your spending limit. Remove rows or raise the limit.</Notice>}
          </div>
          <div className="space-y-2 text-sm">
            <div className="flex gap-2">
              {DEADLINE_MINUTES.map((m) => (
                <Button key={m} variant={deadline === m ? "primary" : "secondary"} onClick={() => setDeadline(m)}>{m} min</Button>
              ))}
            </div>
            <ul className="list-disc space-y-1 pl-5 text-xs text-black/65">
              <li>The countdown starts when the escrow is funded.</li>
              <li>Before the deadline you approve accepted counts once. Providers are paid per accepted text; the unused balance returns to you as credit.</li>
              <li>At or after the deadline anyone can close an unsettled job and the full deposit is credited back to you.</li>
              <li>Credits are withdrawn separately.</li>
            </ul>
            <label className="block">
              <span className="text-black/65">Run label (optional, for evaluation)</span>
              <input className="mt-1 w-full rounded-md border border-black/15 px-2 py-1" placeholder="e.g. remote-gpu" value={label} onChange={(e) => setLabel(e.target.value)} />
            </label>
          </div>
        </div>
        <label className="mt-4 flex items-start gap-2 rounded-md bg-black/[0.03] p-3 text-sm">
          <input type="checkbox" className="mt-1" checked={riskAck} onChange={(e) => setRiskAck(e.target.checked)} />
          <span>
            I understand the contract only enforces the arithmetic: it relies on me to report honest counts, and if I never
            settle, the job expires, I recover the deposit and the providers go unpaid. Providers see this too.
          </span>
        </label>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!ready} busy={busy} onClick={submit}>
          Create draft and fund {formatEth(quoteWei)} test ETH
        </Button>
        {status && <span className="text-sm text-black/65">{status}</span>}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </div>
  );
}

function JobList() {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  useEffect(() => {
    api<{ jobs: JobSummary[] }>("/api/jobs").then((r) => setJobs(r.jobs)).catch(() => setJobs([]));
  }, []);
  const sorted = useMemo(() => jobs ?? [], [jobs]);
  return (
    <Card title="Your jobs">
      {jobs === null ? (
        <p className="text-sm text-black/50">Loading…</p>
      ) : sorted.length === 0 ? (
        <p className="text-sm text-black/50">No jobs yet.</p>
      ) : (
        <ul className="space-y-2">
          {sorted.map((j) => (
            <li key={j.id}>
              <Link href={`/requester/${j.id}`} className="block rounded-md border border-black/10 px-3 py-2 text-sm hover:border-accent">
                <div className="flex items-center justify-between">
                  <span className="mono">{j.id.slice(0, 8)}</span>
                  <Badge tone={j.status === "settled" ? "good" : j.status === "draft" ? "neutral" : "accent"}>{j.status}</Badge>
                </div>
                <div className="text-xs text-black/55">
                  {j.label ? `${j.label} · ` : ""}
                  {j.counts.accepted}/{j.rowCount} accepted · {new Date(j.createdAt).toLocaleString()}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
