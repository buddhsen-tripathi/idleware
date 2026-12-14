export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { purgeExpiredData } = await import("./lib/server/jobs");
  const { sweepExpiredLeases } = await import("./lib/server/scheduler");
  const tick = () => {
    try {
      sweepExpiredLeases();
      const { purged, draftsDeleted } = purgeExpiredData();
      if (purged || draftsDeleted) console.log(`[retention] purged ${purged} job(s), deleted ${draftsDeleted} stale draft(s)`);
    } catch (err) {
      console.error("[retention] sweep failed:", err instanceof Error ? err.message : err);
    }
  };
  tick();
  setInterval(tick, 5 * 60 * 1000).unref();
}
