import { Hono } from "hono";
import type { Env, ApiResponse, SeatMapEntry } from "../shared/types";

export const showtimesRoute = new Hono<{ Bindings: Env }>();

// GET /api/v1/showtimes
showtimesRoute.get("/", async (c) => {
  const {
    movie_id,
    theater,
    date_from,
    date_to,
    chain,
    page = ["1"],
    per_page = ["20"],
  } = c.req.queries();

  const pg = Math.max(1, parseInt(page[0] ?? "1", 10));
  const pp = Math.min(100, Math.max(1, parseInt(per_page[0] ?? "20", 10)));

  let query = `SELECT s.*, m.title_en, m.title_zh, m.poster_url
               FROM showtimes s
               JOIN movies m ON s.unified_movie_id = m.unified_movie_id
               WHERE s.start_time >= datetime('now')`;
  const params: (string | number)[] = [];

  if (movie_id?.[0]) {
    query += ` AND s.unified_movie_id = ?`;
    params.push(movie_id[0]);
  }
  if (theater?.[0]) {
    query += ` AND s.theater LIKE ?`;
    params.push(`%${theater[0]}%`);
  }
  if (date_from?.[0]) {
    query += ` AND s.start_time >= ?`;
    params.push(date_from[0]);
  }
  if (date_to?.[0]) {
    query += ` AND s.start_time <= ?`;
    params.push(date_to[0]);
  }
  if (chain?.[0]) {
    query += ` AND s.chain_name = ?`;
    params.push(chain[0].toLowerCase());
  }

  // Total count
  const countQuery = query.replace(
    /SELECT s\.\*, m\.title_en.*?FROM/,
    "SELECT COUNT(*) as total FROM"
  );
  const { results: countResults } = await c.env.DB.prepare(countQuery)
    .bind(...params)
    .all();
  const total = (countResults?.[0] as { total: number } | undefined)?.total ?? 0;

  // Paginated results
  query += ` ORDER BY s.start_time ASC LIMIT ? OFFSET ?`;
  params.push(pp, (pg - 1) * pp);

  const { results } = await c.env.DB.prepare(query)
    .bind(...params)
    .all();

  const response: ApiResponse<Record<string, unknown>[]> = {
    data: (results ?? []) as Record<string, unknown>[],
    meta: { page: pg, per_page: pp, total },
    error: null,
  };

  return c.json(response);
});

// GET /api/v1/showtimes/:id/seats
showtimesRoute.get("/:id/seats", async (c) => {
  const showtimeId = c.req.param("id");

  // Verify showtime exists
  const showtime = await c.env.DB.prepare(
    `SELECT showtime_id FROM showtimes WHERE showtime_id = ?`
  )
    .bind(showtimeId)
    .first();

  if (!showtime) {
    return c.json(
      { data: null, meta: {}, error: "Showtime not found" },
      404
    );
  }

  const { results } = await c.env.DB.prepare(
    `SELECT row_label, seat_number, status, reserved_until
     FROM seat_maps
     WHERE showtime_id = ?
     ORDER BY row_label, seat_number`
  )
    .bind(showtimeId)
    .all();

  // Group seats by row for easier rendering
  const rows: Record<string, { seat_number: number; status: string; reserved_until: string | null }[]> = {};
  for (const seat of results ?? []) {
    const s = seat as unknown as SeatMapEntry;
    if (!rows[s.row_label]) rows[s.row_label] = [];
    rows[s.row_label].push({
      seat_number: s.seat_number,
      status: s.status,
      reserved_until: s.reserved_until,
    });
  }

  const response: ApiResponse<Record<string, unknown>> = {
    data: {
      showtime_id: showtimeId,
      rows,
    },
    meta: {},
    error: null,
  };

  return c.json(response);
});
