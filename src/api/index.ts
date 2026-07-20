import { Hono } from "hono";
import { cors } from "hono/cors";
import { cache } from "hono/cache";
import type { Env } from "../shared/types";
import { moviesRoute } from "./movies";
import { showtimesRoute } from "./showtimes";
import { reservationsRoute } from "./reservations";
import { bookingsRoute } from "./bookings";

const app = new Hono<{ Bindings: Env }>();

// ── Global middleware ──
app.use("*", cors());
app.use(
  "*",
  cache({
    cacheName: "cinema-api",
    cacheControl: "public, max-age=60",
    wait: false,
  })
);

// Request ID middleware
app.use("*", async (c, next) => {
  const requestId = crypto.randomUUID();
  c.res.headers.set("X-Request-Id", requestId);
  const start = Date.now();
  await next();
  const duration = Date.now() - start;
  console.log(
    JSON.stringify({
      request_id: requestId,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      duration_ms: duration,
    })
  );
});

// ── Health check ──
app.get("/health", (c) => c.json({ status: "ok" }));

// ── API v1 routes ──
app.route("/api/v1/movies", moviesRoute);
app.route("/api/v1/showtimes", showtimesRoute);
app.route("/api/v1/reservations", reservationsRoute);
app.route("/api/v1/bookings", bookingsRoute);

// ── 404 ──
app.notFound((c) =>
  c.json({ data: null, meta: {}, error: "Not found" }, 404)
);

// ── Error handler ──
app.onError((err, c) => {
  console.error("Unhandled error:", err);
  return c.json(
    { data: null, meta: {}, error: "Internal server error" },
    500
  );
});

export default app;
