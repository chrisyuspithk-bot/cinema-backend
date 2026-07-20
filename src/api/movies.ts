import { Hono } from "hono";
import type { Env, ApiResponse, Movie, Showtime } from "../shared/types";

export const moviesRoute = new Hono<{ Bindings: Env }>();

// GET /api/v1/movies
moviesRoute.get("/", async (c) => {
  const { page = "1", per_page = "20", genre, date } = c.req.queries();

  const pg = Math.max(1, parseInt(page[0] ?? "1", 10));
  const pp = Math.min(100, Math.max(1, parseInt(per_page[0] ?? "20", 10)));
  const genreFilter = genre?.[0];
  const dateFilter = date?.[0];

  let query = `SELECT * FROM movies WHERE 1=1`;
  const params: (string | number)[] = [];

  if (genreFilter) {
    query += ` AND genre LIKE ?`;
    params.push(`%${genreFilter}%`);
  }

  if (dateFilter) {
    // Only movies with showtimes on this date
    query += ` AND unified_movie_id IN (
      SELECT DISTINCT unified_movie_id FROM showtimes
      WHERE date(start_time) = ?
    )`;
    params.push(dateFilter);
  }

  // Total count
  const countQuery = query.replace("SELECT *", "SELECT COUNT(*) as total");
  const { results: countResults } = await c.env.DB.prepare(countQuery)
    .bind(...params)
    .all();
  const total = (countResults?.[0] as { total: number } | undefined)?.total ?? 0;

  // Paginated results
  query += ` ORDER BY year DESC, title_en ASC LIMIT ? OFFSET ?`;
  params.push(pp, (pg - 1) * pp);

  const { results } = await c.env.DB.prepare(query)
    .bind(...params)
    .all();

  const response: ApiResponse<Movie[]> = {
    data: (results ?? []) as unknown as Movie[],
    meta: { page: pg, per_page: pp, total },
    error: null,
  };

  return c.json(response);
});

// GET /api/v1/movies/:id
moviesRoute.get("/:id", async (c) => {
  const id = c.req.param("id");

  const movie = await c.env.DB.prepare(
    `SELECT * FROM movies WHERE unified_movie_id = ?`
  )
    .bind(id)
    .first();

  if (!movie) {
    return c.json(
      { data: null, meta: {}, error: "Movie not found" },
      404
    );
  }

  // Fetch upcoming showtimes for this movie
  const { results: showtimes } = await c.env.DB.prepare(
    `SELECT * FROM showtimes
     WHERE unified_movie_id = ? AND start_time >= datetime('now')
     ORDER BY start_time ASC
     LIMIT 50`
  )
    .bind(id)
    .all();

  const response: ApiResponse<{ movie: Movie; showtimes: Showtime[] }> = {
    data: {
      movie: movie as unknown as Movie,
      showtimes: (showtimes ?? []) as unknown as Showtime[],
    },
    meta: {},
    error: null,
  };

  return c.json(response);
});
