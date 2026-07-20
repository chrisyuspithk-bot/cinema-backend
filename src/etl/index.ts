import type { Env, RawScrapeResult, RawMovie, RawShowtime, RawSeatMap } from "../shared/types";
import { ulid } from "../shared/ulid";
import { normaliseTitle, extractYear } from "../shared/normalise";
import { searchMovie } from "./tmdb";
import { distance } from "fastest-levenshtein";

// ── Fuzzy match threshold ──
const FUZZY_THRESHOLD = 0.85;

function fuzzyScore(a: string, b: string): number {
  const na = normaliseTitle(a);
  const nb = normaliseTitle(b);
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 1;
  return 1 - distance(na, nb) / maxLen;
}

// ── Main ETL entry point ──

export default {
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    console.log("[etl] Cron triggered, starting ETL run");
    await runETL(env);
  },

  async fetch(
    _req: Request,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const result = await runETL(env);
    return new Response(JSON.stringify(result, null, 2), {
      headers: { "Content-Type": "application/json" },
    });
  },
};

async function runETL(env: Env) {
  const runId = ulid();
  console.log(`[etl] Run ${runId} starting`);

  // Check if ETL is already running
  const existing = await env.DB.prepare(
    `SELECT run_id FROM etl_runs WHERE status = 'running' LIMIT 1`
  ).first();
  if (existing) {
    console.log(`[etl] Another ETL run is in progress (${(existing as Record<string,string>).run_id}), skipping`);
    return { skipped: true, reason: "another run in progress" };
  }

  await env.DB.prepare(
    `INSERT INTO etl_runs (run_id, started_at, status) VALUES (?, datetime('now'), 'running')`
  ).bind(runId).run();

  let recordsProcessed = 0;

  try {
    // Get last successful ETL timestamp
    const lastRun = await env.DB.prepare(
      `SELECT completed_at FROM etl_runs
       WHERE status = 'completed'
       ORDER BY completed_at DESC LIMIT 1`
    ).first();
    const since = lastRun
      ? (lastRun as Record<string, string>).completed_at
      : "1970-01-01T00:00:00Z";

    // Fetch unprocessed raw scrapes
    const { results: scrapes } = await env.DB.prepare(
      `SELECT id, chain_name, scraped_at, data_json
       FROM raw_scrapes
       WHERE etl_processed = 0
         AND scraped_at > ?
       ORDER BY scraped_at ASC
       LIMIT 50`
    ).bind(since).all();

    if (!scrapes || scrapes.length === 0) {
      console.log("[etl] No new data to process");
      await markCompleted(env, runId, 0);
      return { processed: 0 };
    }

    console.log(`[etl] Processing ${scrapes.length} scrape batches`);

    const statements: D1PreparedStatement[] = [];

    for (const row of scrapes) {
      const data: RawScrapeResult = JSON.parse(
        (row as Record<string, string>).data_json
      );

      for (const movie of data.movies) {
        await processMovie(movie, env, statements);
      }

      for (const showtime of data.showtimes) {
        await processShowtime(showtime, env, statements);
      }

      for (const seatMap of data.seat_maps) {
        await processSeatMap(seatMap, env, statements);
      }

      // Mark as processed
      statements.push(
        env.DB.prepare(
          `UPDATE raw_scrapes SET etl_processed = 1 WHERE id = ?`
        ).bind((row as Record<string, number>).id)
      );

      recordsProcessed++;
    }

    // Execute all statements in a single batch
    await env.DB.batch(statements);

    await markCompleted(env, runId, recordsProcessed);
    console.log(`[etl] Run ${runId} completed: ${recordsProcessed} batches processed`);

    return { processed: recordsProcessed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[etl] Run ${runId} failed: ${msg}`);
    await env.DB.prepare(
      `UPDATE etl_runs SET status = 'failed', completed_at = datetime('now') WHERE run_id = ?`
    ).bind(runId).run();
    return { error: msg };
  }
}

async function markCompleted(env: Env, runId: string, count: number) {
  await env.DB.prepare(
    `UPDATE etl_runs
     SET status = 'completed', completed_at = datetime('now'), records_processed = ?
     WHERE run_id = ?`
  ).bind(count, runId).run();
}

// ── Movie dedup + upsert ──

async function processMovie(
  raw: RawMovie,
  env: Env,
  tx: D1PreparedStatement[]
): Promise<void> {
  // 1. Check if this chain+external_id is already mapped
  const existingMapping = await env.DB.prepare(
    `SELECT unified_movie_id, confidence FROM movie_mappings
     WHERE chain_name = ? AND external_movie_id = ?`
  ).bind(raw.chain_name, raw.external_movie_id).first();

  if (existingMapping) {
    // Already mapped — update showtime associations only
    return;
  }

  const year = raw.year ?? extractYear(raw.title_en);

  // 2. Primary: TMDB lookup
  if (env.TMDB_API_KEY) {
    const tmdb = await searchMovie(raw.title_en, year, env);
    if (tmdb) {
      await upsertMovieWithTmdb(raw, tmdb, env, tx);
      return;
    }
  }

  // 3. Secondary: exact match on (normalised_title, year)
  const normTitle = normaliseTitle(raw.title_en);
  const exactMatch = await env.DB.prepare(
    `SELECT unified_movie_id FROM movies
     WHERE LOWER(title_en) = ? AND (year = ? OR (? IS NULL AND year IS NULL))
     LIMIT 1`
  ).bind(normTitle, year, year).first();

  if (exactMatch) {
    const uid = (exactMatch as Record<string, string>).unified_movie_id;
    tx.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO movie_mappings (chain_name, external_movie_id, unified_movie_id, confidence)
         VALUES (?, ?, ?, ?)`
      ).bind(raw.chain_name, raw.external_movie_id, uid, 0.95)
    );
    return;
  }

  // 4. Tertiary: fuzzy match
  const allMovies = await env.DB.prepare(
    `SELECT unified_movie_id, title_en, title_zh, year FROM movies`
  ).all();

  let bestScore = 0;
  let bestId: string | null = null;

  for (const m of allMovies.results ?? []) {
    const movie = m as Record<string, string | number | null>;
    const enScore = fuzzyScore(raw.title_en, String(movie.title_en ?? ""));
    const zhScore = raw.title_zh
      ? fuzzyScore(raw.title_zh, String(movie.title_zh ?? ""))
      : 0;
    const score = Math.max(enScore, zhScore);
    if (score > bestScore && score >= FUZZY_THRESHOLD) {
      bestScore = score;
      bestId = movie.unified_movie_id as string;
    }
  }

  if (bestId) {
    tx.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO movie_mappings (chain_name, external_movie_id, unified_movie_id, confidence)
         VALUES (?, ?, ?, ?)`
      ).bind(raw.chain_name, raw.external_movie_id, bestId, Math.round(bestScore * 100) / 100)
    );
    return;
  }

  // 5. No match — create new movie
  const newId = ulid();
  tx.push(
    env.DB.prepare(
      `INSERT OR IGNORE INTO movies (unified_movie_id, title_en, title_zh, year, poster_url, synopsis, genre, tmdb_enriched)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    ).bind(
      newId,
      raw.title_en,
      raw.title_zh ?? null,
      year,
      raw.poster_url ?? null,
      raw.synopsis ?? null,
      raw.genre ? JSON.stringify(raw.genre) : null
    )
  );

  tx.push(
    env.DB.prepare(
      `INSERT OR IGNORE INTO movie_mappings (chain_name, external_movie_id, unified_movie_id, confidence)
       VALUES (?, ?, ?, ?)`
    ).bind(raw.chain_name, raw.external_movie_id, newId, 1.0)
  );
}

// ── Movie upsert with TMDB data ──

async function upsertMovieWithTmdb(
  raw: RawMovie,
  tmdb: NonNullable<Awaited<ReturnType<typeof searchMovie>>>,
  env: Env,
  tx: D1PreparedStatement[]
): Promise<void> {
  // Check if TMDB ID already exists
  const existing = await env.DB.prepare(
    `SELECT unified_movie_id FROM movies WHERE tmdb_id = ?`
  ).bind(tmdb.tmdb_id).first();

  if (existing) {
    const uid = (existing as Record<string, string>).unified_movie_id;
    tx.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO movie_mappings (chain_name, external_movie_id, unified_movie_id, confidence)
         VALUES (?, ?, ?, ?)`
      ).bind(raw.chain_name, raw.external_movie_id, uid, 1.0)
    );
    return;
  }

  const newId = ulid();
  tx.push(
    env.DB.prepare(
      `INSERT OR IGNORE INTO movies (unified_movie_id, tmdb_id, title_en, title_zh, year, poster_url, synopsis, genre, tmdb_enriched)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).bind(
      newId,
      tmdb.tmdb_id,
      tmdb.title_en,
      tmdb.title_zh,
      tmdb.year,
      tmdb.poster_url,
      tmdb.synopsis,
      tmdb.genre
    )
  );

  tx.push(
    env.DB.prepare(
      `INSERT OR IGNORE INTO movie_mappings (chain_name, external_movie_id, unified_movie_id, confidence)
       VALUES (?, ?, ?, ?)`
    ).bind(raw.chain_name, raw.external_movie_id, newId, 1.0)
  );
}

// ── Showtime upsert ──

async function processShowtime(
  raw: RawShowtime,
  env: Env,
  tx: D1PreparedStatement[]
): Promise<void> {
  // Look up unified movie ID
  const mapping = await env.DB.prepare(
    `SELECT unified_movie_id FROM movie_mappings
     WHERE chain_name = ? AND external_movie_id = ?`
  ).bind(raw.chain_name, raw.external_movie_id).first();

  if (!mapping) {
    console.warn(
      `[etl] No mapping for ${raw.chain_name}/${raw.external_movie_id}, skipping showtime`
    );
    return;
  }

  const uid = (mapping as Record<string, string>).unified_movie_id;
  const showtimeId = ulid();

  tx.push(
    env.DB.prepare(
      `INSERT OR REPLACE INTO showtimes (showtime_id, unified_movie_id, chain_name, theater, screen, start_time, end_time, price, language, subtitles, scraped_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      showtimeId,
      uid,
      raw.chain_name,
      raw.theater,
      raw.screen ?? null,
      raw.start_time,
      raw.end_time ?? null,
      raw.price ?? null,
      raw.language ?? null,
      raw.subtitles ? JSON.stringify(raw.subtitles) : null,
      new Date().toISOString()
    )
  );
}

// ── Seat map upsert ──

async function processSeatMap(
  raw: RawSeatMap,
  env: Env,
  tx: D1PreparedStatement[]
): Promise<void> {
  // Find the showtime this seat map belongs to
  const showtime = await env.DB.prepare(
    `SELECT showtime_id FROM showtimes
     WHERE chain_name = ? AND external_showtime_id = ?
     LIMIT 1`
  ).bind(raw.chain_name, raw.external_showtime_id).first();

  if (!showtime) {
    console.warn(
      `[etl] No showtime found for ${raw.chain_name}/${raw.external_showtime_id}, skipping seat map`
    );
    return;
  }

  const sid = (showtime as Record<string, string>).showtime_id;

  for (const row of raw.rows) {
    for (const seat of row.seats) {
      tx.push(
        env.DB.prepare(
          `INSERT OR REPLACE INTO seat_maps (showtime_id, row_label, seat_number, status, version)
           VALUES (?, ?, ?, ?, 1)`
        ).bind(sid, row.row_label, seat.seat_number, seat.status)
      );
    }
  }
}
