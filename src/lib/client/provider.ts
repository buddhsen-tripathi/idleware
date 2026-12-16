"use client";
import { HEARTBEAT_MS, IDLE_POLL_MS, type Backend } from "../config";
import { QUALIFICATION_PASSAGES } from "../qualification";
import { ApiError, api } from "./api";
import { Embedder } from "./embedder";

export type Phase = "idle" | "loading" | "qualifying" | "ready" | "working" | "paused" | "stopped" | "error";

export interface ProviderState {
  phase: Phase;
  backend: Backend;
  deviceId: string;
  coldStartMs?: number;
  firstInferenceMs?: number;
  warmRate?: number;
  minCosine?: number;
  liveRate?: number;
  processed: number;
  batches: number;
  current?: { leaseId: string; rows: number; startedAt: number };
  waiting?: string;
  error?: string;
  /** WebGPU failed: the UI may offer CPU mode, with consent. */
  offerCpu?: boolean;
  download?: number;
}

export interface BatchLog {
  at: number;
  leaseId: string;
  rows: number;
  ms?: number;
  outcome: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the provider loop: qualify, then lease → embed → submit, one batch at a time. */
export class ProviderRuntime {
  state: ProviderState;
  private embedder: Embedder | null = null;
  private stopped = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private onPageHide = () => this.beaconOffline();
  private onVisible = () => {
    if (!document.hidden && !this.stopped) void this.beat();
  };

  constructor(
    backend: Backend,
    private onState: (s: ProviderState) => void,
    private onLog: (l: BatchLog) => void,
  ) {
    this.state = { phase: "idle", backend, deviceId: crypto.randomUUID(), processed: 0, batches: 0 };
  }

  private set(patch: Partial<ProviderState>) {
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }

  async start() {
    this.stopped = false;
    try {
      this.set({ phase: "loading", error: undefined, offerCpu: false });
      this.embedder = new Embedder(this.state.backend, (p) => {
        if (typeof p.progress === "number") this.set({ download: p.progress });
      });
      const coldStartMs = await this.embedder.load();
      if (this.stopped) return;
      this.set({ phase: "qualifying", coldStartMs, download: undefined });

      // First inference (includes shader/kernel compilation), then a timed warm run.
      const first = await this.embedder.embed(QUALIFICATION_PASSAGES);
      const warm = await this.embedder.embed(QUALIFICATION_PASSAGES);
      if (this.stopped) return;
      const warmRate = QUALIFICATION_PASSAGES.length / (warm.ms / 1000);
      const res = await api<{ minCosine: number }>("/api/providers/qualify", {
        body: {
          deviceId: this.state.deviceId,
          backend: this.state.backend,
          coldStartMs,
          warmRate,
          vectors: warm.vectors,
        },
      });
      if (this.stopped) {
        // Stop may have been pressed while the qualification request was in flight.
        this.beaconOffline();
        return;
      }
      this.set({ phase: "ready", firstInferenceMs: first.ms, warmRate, minCosine: res.minCosine });
    } catch (err) {
      // Terminating the worker rejects the pending load or test batch.
      if (this.stopped) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.embedder?.terminate();
      this.embedder = null;
      this.set({ phase: "error", error: msg, offerCpu: this.state.backend === "gpu" });
      return;
    }

    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
    window.addEventListener("pagehide", this.onPageHide);
    document.addEventListener("visibilitychange", this.onVisible);
    this.loop();
  }

  private async beat() {
    try {
      await api("/api/providers/heartbeat", { body: { deviceId: this.state.deviceId, paused: this.state.phase === "paused" } });
    } catch (err) {
      if (err instanceof ApiError && (err.code === "device_mismatch" || err.status === 401 || err.status === 403)) {
        this.fail(err.message);
      }
    }
  }

  private async loop() {
    while (!this.stopped) {
      if (this.state.phase === "paused") {
        await sleep(500);
        continue;
      }
      try {
        const r = await api<{ lease: null | { leaseId: string; token: string; rows: { rowId: string; text: string }[]; renewEveryMs: number }; retryAfterMs?: number; reason?: string }>(
          "/api/lease",
          { body: { deviceId: this.state.deviceId } },
        );
        if (this.stopped) return;
        if (!r.lease) {
          this.set({ phase: "ready", waiting: r.reason === "no_jobs" ? "No assigned jobs yet" : "No pending rows right now" });
          await sleep(r.retryAfterMs ?? IDLE_POLL_MS);
          continue;
        }
        await this.process(r.lease);
      } catch (err) {
        if (this.stopped) return;
        if (err instanceof ApiError && err.code === "active_batch") {
          const exp = (err.details as { expiresAt?: number })?.expiresAt ?? Date.now() + 5000;
          this.set({ waiting: "A previous batch from this wallet is still leased; waiting for it to expire" });
          await sleep(Math.min(Math.max(exp - Date.now() + 500, 1000), 61_000));
        } else if (err instanceof ApiError && (err.code === "device_mismatch" || err.status === 401 || err.status === 403)) {
          return this.fail(err.message);
        } else {
          this.set({ waiting: `Retrying after error: ${err instanceof Error ? err.message : String(err)}` });
          await sleep(IDLE_POLL_MS);
        }
      }
    }
  }

  private async process(lease: { leaseId: string; token: string; rows: { rowId: string; text: string }[]; renewEveryMs: number }) {
    const startedAt = Date.now();
    this.set({ phase: "working", waiting: undefined, current: { leaseId: lease.leaseId, rows: lease.rows.length, startedAt } });
    let lost = false;
    const renew = setInterval(async () => {
      try {
        await api("/api/lease/renew", { body: { leaseId: lease.leaseId, token: lease.token } });
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) lost = true;
      }
    }, lease.renewEveryMs);
    try {
      const { vectors, ms } = await this.embedder!.embed(lease.rows.map((r) => r.text));
      if (this.stopped) return;
      if (lost) {
        this.onLog({ at: Date.now(), leaseId: lease.leaseId, rows: lease.rows.length, ms, outcome: "lease lost before submit" });
        return;
      }
      const body = {
        leaseId: lease.leaseId,
        token: lease.token,
        computeMs: ms,
        results: lease.rows.map((r, i) => ({ rowId: r.rowId, vector: vectors[i] })),
      };
      try {
        // Retry on network failure (e.g. the laptop dropped off Wi-Fi). If the lease
        // expired meanwhile, the coordinator answers 410 and the late result is rejected.
        for (let attempt = 0; ; attempt++) {
          try {
            await api("/api/result", { body });
            break;
          } catch (err) {
            if (err instanceof ApiError || this.stopped || attempt >= 90) throw err;
            this.set({ waiting: "Network error while submitting; retrying…" });
            await sleep(2000);
          }
        }
        this.set({ waiting: undefined });
        this.set({
          processed: this.state.processed + lease.rows.length,
          batches: this.state.batches + 1,
          liveRate: lease.rows.length / (ms / 1000),
        });
        this.onLog({ at: Date.now(), leaseId: lease.leaseId, rows: lease.rows.length, ms, outcome: "submitted for review" });
      } catch (err) {
        const outcome = err instanceof ApiError ? `${err.status === 410 ? "late result rejected" : "rejected"}: ${err.message}` : String(err);
        this.onLog({ at: Date.now(), leaseId: lease.leaseId, rows: lease.rows.length, ms, outcome });
      }
    } finally {
      clearInterval(renew);
      if (!this.stopped && this.state.phase === "working") this.set({ phase: "ready", current: undefined });
      else this.set({ current: undefined });
    }
  }

  pause() {
    if (this.state.phase === "ready" || this.state.phase === "working") {
      this.set({ phase: "paused", waiting: undefined });
      this.beat();
    }
  }

  resume() {
    if (this.state.phase === "paused") {
      this.set({ phase: "ready" });
      this.beat();
    }
  }

  private fail(message: string) {
    this.teardown();
    this.set({ phase: "error", error: message, current: undefined });
  }

  private teardown() {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    window.removeEventListener("pagehide", this.onPageHide);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.embedder?.terminate();
    this.embedder = null;
  }

  async stop() {
    const wasQualified = !!this.heartbeat;
    this.teardown();
    this.set({ phase: "stopped", current: undefined, waiting: undefined });
    if (wasQualified) {
      await api("/api/providers/heartbeat", { body: { deviceId: this.state.deviceId, offline: true } }).catch(() => {});
    }
  }

  private beaconOffline() {
    const body = new Blob([JSON.stringify({ deviceId: this.state.deviceId, offline: true })], { type: "application/json" });
    navigator.sendBeacon("/api/providers/heartbeat", body);
  }
}
