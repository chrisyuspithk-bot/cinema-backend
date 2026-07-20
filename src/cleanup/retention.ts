import type { Env } from "../shared/types";

export default {
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    console.log("[retention] Starting data retention cleanup");

    // Delete seat maps for showtimes older than 7 days
    const seatsDeleted = await env.DB.prepare(
      `DELETE FROM seat_maps
       WHERE showtime_id IN (
         SELECT showtime_id FROM showtimes
         WHERE start_time < datetime('now', '-7 days')
       )`
    ).run();
    console.log(`[retention] Deleted ${seatsDeleted.meta?.changes ?? 0} old seat rows`);

    // Delete showtimes older than 30 days
    const showtimesDeleted = await env.DB.prepare(
      `DELETE FROM showtimes
       WHERE start_time < datetime('now', '-30 days')`
    ).run();
    console.log(`[retention] Deleted ${showtimesDeleted.meta?.changes ?? 0} old showtimes`);

    // Delete raw scrapes older than 14 days
    const scrapesDeleted = await env.DB.prepare(
      `DELETE FROM raw_scrapes
       WHERE scraped_at < datetime('now', '-14 days')`
    ).run();
    console.log(`[retention] Deleted ${scrapesDeleted.meta?.changes ?? 0} old scrape records`);

    // Release stale scraper locks (older than 4 hours)
    const locksReleased = await env.DB.prepare(
      `DELETE FROM scraper_locks
       WHERE started_at < datetime('now', '-4 hours')`
    ).run();
    console.log(`[retention] Released ${locksReleased.meta?.changes ?? 0} stale locks`);

    console.log("[retention] Cleanup complete");
  },
};
