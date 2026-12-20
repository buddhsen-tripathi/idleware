export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { purgeExpiredData } = await import("./lib/server/retention");
  const { sweepExpiredLeases } = await import("./lib/server/scheduler");
  const { runSpotChecks } = await import("./lib/server/spot-check");
  const tick = () => {
    try {
      sweepExpiredLeases();
      const { purged, draftsDeleted } = purgeExpiredData();
      if (purged || draftsDeleted) console.log(`[retention] purged ${purged} job(s), deleted ${draftsDeleted} stale draft(s)`);
    } catch {
      console.error("[retention] sweep failed");
    }
  };
  tick();
  // Finish checks that a restart interrupted.
  void runSpotChecks();
  setInterval(tick, 5 * 60 * 1000).unref();
}
