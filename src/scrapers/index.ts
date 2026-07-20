import type { Env } from "../shared/types";
import { BroadwayScraper } from "./config/broadway";
import { MCLScraper } from "./config/mcl";
import { EmperorScraper } from "./config/emperor";
import { CinemaCityScraper } from "./config/cinemacity";
import { BaseScraper } from "./base";

const ALL_SCRAPERS: BaseScraper[] = [
  new BroadwayScraper(),
  new MCLScraper(),
  new EmperorScraper(),
  new CinemaCityScraper(),
];

async function releaseStaleLocks(env: Env): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM scraper_locks
     WHERE started_at < datetime('now', '-4 hours')`
  ).run();
}

export default {
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    console.log("[scraper] Cron triggered, starting scrape cycle");
    await releaseStaleLocks(env);

    for (const scraper of ALL_SCRAPERS) {
      const acquired = await scraper.acquireLock(env);
      if (!acquired) continue;

      try {
        const result = await scraper.scrape(env);
        await scraper.saveResult(result, env);
      } catch (err) {
        console.error(
          `[scraper] Unexpected error for chain ${scraper["config"].name}:`,
          err
        );
      } finally {
        await scraper.releaseLock(env);
      }
    }

    console.log("[scraper] Scrape cycle complete");
  },

  // Allow manual trigger via HTTP for testing
  async fetch(
    _req: Request,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const results: Record<string, unknown> = {};
    await releaseStaleLocks(env);

    for (const scraper of ALL_SCRAPERS) {
      const acquired = await scraper.acquireLock(env);
      if (!acquired) {
        results[scraper["config"].name] = { skipped: "lock held" };
        continue;
      }

      try {
        const result = await scraper.scrape(env);
        await scraper.saveResult(result, env);
        results[scraper["config"].name] = {
          movies: result.movies.length,
          showtimes: result.showtimes.length,
          errors: result.errors,
        };
      } finally {
        await scraper.releaseLock(env);
      }
    }

    return new Response(JSON.stringify(results, null, 2), {
      headers: { "Content-Type": "application/json" },
    });
  },
};
