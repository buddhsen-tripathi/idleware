"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Layers, Plus } from "lucide-react";
import { RequireSession } from "@/components/WalletButton";
import { Badge, Notice } from "@/components/ui";
import { api } from "@/lib/client/api";
import { errorMessage } from "@/lib/client/wallet";

interface JobSummary {
  id: string;
  status: string;
  label: string | null;
  rowCount: number;
  createdAt: number;
  deadlineAt: number | null;
  counts: { accepted: number; failed: number };
}

export default function JobsPage() {
  return (
    <RequireSession title="My jobs">
      <JobList />
    </RequireSession>
  );
}

function JobList() {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ jobs: JobSummary[] }>("/api/jobs")
      .then((r) => setJobs(r.jobs))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  return (
    <>
      <div className="flex items-center justify-between">
        <h1>My jobs</h1>
        <Link
          href="/requester"
          className="inline-flex items-center gap-2 rounded-lg bg-ink px-3 py-2 text-[13px] font-medium text-white hover:bg-zinc-700"
        >
          <Plus size={15} />
          New job
        </Link>
      </div>
      {error ? (
        <Notice tone="bad">{error}</Notice>
      ) : !jobs ? (
        <p className="text-muted">Loading…</p>
      ) : !jobs.length ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-line py-16 text-muted">
          <Layers />
          No jobs yet
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {jobs.map((j) => {
            const expired = (j.status === "funded" || j.status === "settling") && j.deadlineAt && j.deadlineAt <= Date.now();
            return (
              <li key={j.id}>
                <Link
                  href={`/requester/${j.id}`}
                  className="flex items-center gap-3 rounded-xl px-4 py-3 hover:bg-surface sm:gap-6"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{j.label || `Job ${j.id.slice(0, 8)}`}</p>
                    <p className="mt-1 text-xs text-muted">{new Date(j.createdAt).toLocaleString()}</p>
                  </div>
                  <span className="text-[13px] tabular-nums text-muted">
                    {j.counts.accepted}/{j.rowCount}
                    <span className="hidden sm:inline"> accepted</span>
                  </span>
                  <Badge
                    tone={expired ? "warn" : j.status === "settled" ? "good" : j.status === "funded" ? "accent" : "neutral"}
                  >
                    {expired ? "expired" : j.status}
                  </Badge>
                  <ChevronRight size={15} className="text-muted" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
