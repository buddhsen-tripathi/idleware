import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/client/api";
import { errorMessage } from "@/lib/client/wallet";
import { JOB_POLL_MS } from "@/lib/config";
import type { JobView } from "@/lib/server/job-queries";

type Job = JobView & { syncPending?: boolean };

export function useJob(id: string) {
  const [job, setJob] = useState<Job | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(false);

  const refresh = useCallback(async function load(): Promise<Job | undefined> {
    if (!mounted.current) return;
    clearTimeout(timer.current);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = await api<Job>(`/api/jobs/${id}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setJob(next);
      setLoadError(null);
      // Only unfinished jobs need regular reads. Background reviews still need
      // to progress if the requester is looking at a different browser tab.
      if (next.status === "funded" && !next.complete && !next.expired) {
        timer.current = setTimeout(load, document.hidden ? 10_000 : JOB_POLL_MS);
      } else if ((next.status === "funded" || next.status === "settling") && !next.expired && next.deadlineAt) {
        timer.current = setTimeout(load, Math.max(1000, next.deadlineAt - Date.now() + 250));
      }
      return next;
    } catch (err) {
      if (controller.signal.aborted) return;
      setLoadError(errorMessage(err));
      if (!(err instanceof ApiError) || err.status >= 500) timer.current = setTimeout(load, 15_000);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [id]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const onVisible = () => {
      if (!document.hidden && !request.current) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      request.current?.abort();
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return { job, loadError, refresh };
}
