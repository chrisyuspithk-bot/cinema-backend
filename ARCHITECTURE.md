# Backend Architecture – Hong Kong Cinema Aggregator

Cloudflare Workers, D1 (SQLite), and Hono backend that aggregates movie
showtime and seating data from 4+ Hong Kong cinema chains. Serverless,
globally distributed, with clear separation of concerns.

**Focus areas**: scraping resilience, data normalisation, API design,
concurrency, and operational readiness.


## 1. Cinema Chains

| Chain            | Website                                | Showtimes Page                                    | Notes |
|------------------|----------------------------------------|---------------------------------------------------|-------|
| Broadway Circuit | https://www.cinema.com.hk/en           | `/en/movie/now-showing`                           | Largest HK chain; also operates PALACE, MOViE MOViE, B+, MY CINEMA |
| MCL Cinemas      | https://www.mclcinema.com/             | `/NowShowing.aspx`                                | Second-largest; also operates MCL Cinemas Plus+ (joint with Emperor) |
| Emperor Cinemas  | https://www.emperorcinemas.com/        | API-driven; check browser devtools for XHR calls  | Also operates Emperor Cinemas Plus+ |
| Cinema City      | https://www.cinemacity.com.hk/         | `/en/ticketing`                                   | Smaller chain; Chai Wan, Langham Place, Metroplex, etc. |

Each chain has its own HTML structure and data-loading pattern. Scraper
selectors are externalised per chain in `src/scrapers/config/<chain>.ts`.

**Note**: Broadway Circuit's domain (`cinema.com.hk`) is separate from MCL
(`mclcinema.com`) and Emperor (`emperorcinemas.com`), though Broadway and MCL
sometimes share the same underlying ticketing platform — check for common API
patterns.


## 2. System Goals

- **Aggregate** data from 4+ cinema chains (Broadway, MCL, Emperor, Cinema City).
- **Normalise** disparate movie titles and showtime formats into a unified catalog.
- **Serve** showtimes, seat maps, and handle seat reservations with low latency.
- **Operate** at 100k+ DAU with <100ms P95 reads, graceful write scaling.
- **Survive** frequent website layout changes with minimal manual intervention.


## 3. High-Level Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Cron Triggers                         │
│  scraper-cron (every 2h)    cleanup-cron (every 1m)     │
└──────────┬──────────────────────────────────────────────┘
           │
     ┌─────┴──────────────────────────────────┐
     │         Scraper Worker                  │
     │  (one per chain, or dispatch by chain)  │
     │  Cheerio → JSON extraction → LLM fallback│
     └─────┬──────────────────────────────────┘
           │ write raw JSON
     ┌─────▼──────────────────────────────────┐
     │         raw_scrapes (D1)                │
     └─────┬──────────────────────────────────┘
           │ on-complete trigger
     ┌─────▼──────────────────────────────────┐
     │         ETL Worker                      │
     │  Dedup → TMDB enrich → upsert catalog   │
     └─────┬──────────────────────────────────┘
           │ write normalised rows
     ┌─────▼──────────────────────────────────┐
     │  movies / showtimes / seat_maps (D1)   │
     └─────┬──────────────────────────────────┘
           │
     ┌─────▼──────────────────────────────────┐
     │         API Worker (Hono)               │
     │  Cache API (short TTL) + KV (summaries) │
     └─────┬──────────────────────────────────┘
           │
     ┌─────▼──────────┐
     │  Mobile / Web   │
     └────────────────┘
```

**Key change from v1**: ETL no longer runs on an independent cron. Scrapers
write a completion marker to D1 when finished; the ETL Worker is triggered
immediately by that marker (via a D1 `run_etl` flag or a Cloudflare Queue).
This eliminates the 2–6 hour lag between scrape and unified data.


## 4. Technology Stack

| Layer          | Technology                        | Why |
|----------------|-----------------------------------|-----|
| **Runtime**    | Cloudflare Workers (TypeScript)   | Global edge, zero ops, auto-scaling |
| **Framework**  | Hono v4+                          | Lightweight routing, middleware (cors, cache, rate-limit) |
| **Database**   | Cloudflare D1 (SQLite)            | Serverless SQL, global read replicas, free tier generous |
| **Cache**      | Cache API + KV                    | Cache API for short-TTL (<60s); KV for pre-computed summaries |
| **Scraping**   | Cheerio (+ Browser Rendering as fallback) | Cheerio covers 90%+; browser only when JS is mandatory |
| **Scheduling** | Cloudflare Cron Triggers          | Native, reliable, free |
| **Queue**      | Cloudflare Queues (optional)      | Decouple scrape completion → ETL trigger |
| **Monitoring** | Workers Logs + structured logging | Correlate requests across layers |
| **Auth**       | API key (internal) / JWT (public) | Simple, stateless |


## 5. Component Breakdown

### 5.1. Scraping Layer

**Design**: One Worker. Each chain is a module implementing a `Scraper`
interface. A top-level handler iterates chains, acquires a lightweight lock
(see 5.1.1), scrapes, and writes.

**Extraction strategy** (tried in order):

1. **Embedded JSON** — sniff `window.__INITIAL_STATE__`, GraphQL introspection,
   or XHR payloads in `<script>` tags. This is the most stable source and
   should be preferred wherever available.

2. **CSS selectors** — Cheerio with selectors externalised in a per-chain
   config object (`selectors.ts`). No selectors inlined in scraping logic.

3. **LLM fallback** — send the HTML snippet to a fast LLM (Cloudflare AI
   Workers, Groq, or OpenAI 4o-mini) with a JSON schema prompt. Handles
   unanticipated layout changes. Only invoked when layers 1 and 2 both fail.

**Browser rendering**: Most cinema sites serve showtimes as server-rendered
HTML or JSON. Avoid Puppeteer/Browserless unless a specific chain requires JS
execution. If needed, use Cloudflare Browser Rendering (managed, pay-per-use).
Estimate: ~$0.05–0.15/scrape if browser rendering is needed, so gate it behind
a per-chain flag and only enable for chains that truly need it.

**Output**: Normalised JSON conforming to `RawMovie`, `RawShowtime`, `RawSeat`
interfaces. Written to D1 `raw_scrapes` with `chain_name`, `scraped_at`, and
the extracted JSON.

**Retry**: Exponential backoff on HTTP errors, max 3 attempts, jitter on retry
delay.

#### 5.1.1. Overlap Prevention

Each scraper run acquires a lock before starting:

```sql
INSERT INTO scraper_locks (chain_name, started_at, worker_id)
VALUES (?, datetime('now'), ?)
ON CONFLICT(chain_name) DO NOTHING;
```

If `rows_affected = 0`, another instance is already scraping that chain —
skip this run. The lock row is deleted when scraping completes (success or
failure). A cleanup cron releases locks older than 4 hours (stuck runs).


### 5.2. ETL Layer (Normalisation & Dedup)

**Trigger**: Runs immediately after scrapers complete, not on a fixed cron.
The scraper Worker sends a message to a Cloudflare Queue (or sets a flag in
D1) when all chains are done. If using a flag, a 1-minute cron polls it.

**Process**:

1. Read new records from `raw_scrapes` since `last_etl_run`.
2. For each movie:
   - **Primary**: `tmdb_id` — query TMDB API by title + year. Cache TMDB
     lookups in KV (24h TTL) to reduce API calls. If TMDB is down or
     rate-limited, fall back to secondary/tertiary matching only.
   - **Secondary**: exact match on `(title_normalised, year)` where title is
     lowercased, punctuation-stripped.
   - **Tertiary**: fuzzy string similarity on English + Chinese titles
     (use `fastest-levenshtein` or `string-similarity-js`). Threshold ≥ 0.85.
   - Match found → link to existing `unified_movie_id`; insert mapping with
     `confidence` score.
   - No match → create new movie row (enrich with TMDB if available) and
     insert mapping.
3. Upsert showtimes linked to `unified_movie_id`.
4. Upsert seat maps (row-level) per showtime. Only write changed rows —
   compare hash of seat grid with stored hash.

**Atomicity**: The entire ETL run is wrapped in a D1 transaction. On failure,
rollback and log the error to `etl_errors`. The next run will retry the same
batch.

**TMDB fallback**: If TMDB API is unreachable or rate-limited, enrich with
placeholder metadata and flag the movie row (`tmdb_enriched = 0`). A separate
backfill job runs daily to enrich any un-enriched movies.


### 5.3. Unified Data Model (D1)

```sql
-- Canonical movie (TMDB-enriched)
CREATE TABLE movies (
    unified_movie_id  TEXT PRIMARY KEY,  -- ULID
    tmdb_id           INTEGER,
    title_en          TEXT NOT NULL,
    title_zh          TEXT,
    year              INTEGER,
    genre             TEXT,              -- JSON array
    poster_url        TEXT,
    synopsis          TEXT,
    tmdb_enriched     INTEGER DEFAULT 0,
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now'))
);

-- Chain-specific IDs → unified ID
CREATE TABLE movie_mappings (
    chain_name        TEXT NOT NULL,
    external_movie_id TEXT NOT NULL,
    unified_movie_id  TEXT NOT NULL,
    confidence        REAL NOT NULL,     -- 0.0–1.0
    PRIMARY KEY (chain_name, external_movie_id)
);

-- Showtimes
CREATE TABLE showtimes (
    showtime_id       TEXT PRIMARY KEY,  -- ULID
    unified_movie_id  TEXT NOT NULL,
    chain_name        TEXT NOT NULL,
    theater           TEXT NOT NULL,
    screen            TEXT,
    start_time        TEXT NOT NULL,     -- ISO 8601
    end_time          TEXT,
    price             REAL,
    language          TEXT,              -- 'en', 'zh', etc.
    subtitles         TEXT,              -- JSON array
    scraped_at        TEXT NOT NULL
);

-- Seat maps (one row per seat per showtime)
CREATE TABLE seat_maps (
    showtime_id       TEXT NOT NULL,
    row_label         TEXT NOT NULL,
    seat_number       INTEGER NOT NULL,
    status            TEXT NOT NULL      -- 'available','reserved','booked','unavailable'
                      DEFAULT 'available',
    reserved_until    TEXT,              -- ISO 8601, NULL if not reserved
    reservation_id    TEXT,              -- client-generated, idempotency key
    version           INTEGER DEFAULT 1, -- optimistic lock
    PRIMARY KEY (showtime_id, row_label, seat_number)
);

-- Raw scraped data (audit trail)
CREATE TABLE raw_scrapes (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    chain_name        TEXT NOT NULL,
    scraped_at        TEXT NOT NULL DEFAULT (datetime('now')),
    data_json         TEXT NOT NULL,     -- full extracted JSON
    etl_processed     INTEGER DEFAULT 0,
    error_log         TEXT
);

-- Scraper overlap prevention
CREATE TABLE scraper_locks (
    chain_name        TEXT PRIMARY KEY,
    started_at        TEXT NOT NULL,
    worker_id         TEXT NOT NULL
);

-- ETL run tracking
CREATE TABLE etl_runs (
    run_id            TEXT PRIMARY KEY,
    started_at        TEXT NOT NULL,
    completed_at      TEXT,
    records_processed INTEGER,
    status            TEXT DEFAULT 'running'  -- 'running','completed','failed'
);
```

**Indexes**:

```sql
CREATE INDEX idx_showtimes_movie_time  ON showtimes(unified_movie_id, start_time);
CREATE INDEX idx_showtimes_chain_time  ON showtimes(chain_name, start_time);
CREATE INDEX idx_showtimes_date        ON showtimes(start_time);
CREATE INDEX idx_seats_showtime_status ON seat_maps(showtime_id, status);
CREATE INDEX idx_seats_reserved        ON seat_maps(reserved_until)
    WHERE status = 'reserved';         -- partial index for cleanup queries
CREATE INDEX idx_mappings_unified      ON movie_mappings(unified_movie_id);
CREATE INDEX idx_raw_scrapes_chain_ts  ON raw_scrapes(chain_name, scraped_at);
```


### 5.4. API Layer (Hono)

**Endpoints**:

| Method   | Endpoint                          | Description |
|----------|-----------------------------------|-------------|
| `GET`    | `/api/v1/movies`                  | List movies (pagination, genre/date filters) |
| `GET`    | `/api/v1/movies/:id`              | Movie detail + upcoming showtimes |
| `GET`    | `/api/v1/showtimes`               | Query by `movie_id`, `theater`, `date` range |
| `GET`    | `/api/v1/showtimes/:id/seats`     | Seat map for a showtime |
| `POST`   | `/api/v1/reservations`            | Create temporary reservation (5-min hold) |
| `POST`   | `/api/v1/bookings`                | Confirm booking |
| `DELETE` | `/api/v1/reservations/:id`        | Release reservation |

**Caching strategy** (corrected from v1):

| Endpoint          | Backend        | TTL    | Why |
|-------------------|----------------|--------|-----|
| `/movies`         | Cache API      | 60s    | Absorbs traffic spikes, consistent |
| `/showtimes`      | Cache API      | 60s    | Same |
| `/seats`          | Cache API      | 10s    | Frequently changing; Cache API is consistent (unlike KV) |
| Today's summaries | KV             | 15min  | Pre-computed, eventually consistent is fine |

Cache API (`caches.default`) is the right choice for TTLs under 60 seconds
because it's strongly consistent — no propagation delay. KV is for
pre-computed data where eventual consistency is acceptable.

**Rate limiting**: Apply per-endpoint limits via Hono middleware or
Cloudflare WAF rules:
- `GET` endpoints: 60 req/min per IP (generous for reads)
- `POST /reservations`, `POST /bookings`: 10 req/min per IP
- `DELETE /reservations`: 30 req/min per IP

**Response envelope**:

```json
{
  "data": { ... },
  "meta": { "page": 1, "per_page": 20, "total": 142 },
  "error": null
}
```

**Structured logging**: Each request gets a `request_id` (ULID generated at
edge). Pass it through response headers (`X-Request-Id`). Log every D1 query
with `request_id`, query duration, and rows returned. Emit logs as JSON for
Cloudflare Logpush or manual tailing.


### 5.5. Seat Reservation & Concurrency

D1 is SQLite — writes go through a single primary. Realistic write throughput
is **10–30 TPS**, not 1,000. At 100k DAU with peak booking, this is the
primary bottleneck. Design accordingly.

**Reservation flow** (optimistic locking, no `FOR UPDATE`):

```sql
BEGIN TRANSACTION;

-- 1. Read current state
SELECT status, reserved_until, version
FROM seat_maps
WHERE showtime_id = ? AND row_label = ? AND seat_number = ?;

-- 2. Application-level check:
--    - If status = 'booked' → reject (409)
--    - If status = 'reserved' AND reserved_until > NOW() → reject (409)
--    - Otherwise → proceed

-- 3. Attempt update with version check
UPDATE seat_maps
SET status = 'reserved',
    reserved_until = datetime('now', '+5 minutes'),
    reservation_id = ?,
    version = version + 1
WHERE showtime_id = ?
  AND row_label = ?
  AND seat_number = ?
  AND version = ?;          -- compare with value from step 1

-- 4. If rows_affected = 0 → version changed → conflict (409)
COMMIT;
```

This avoids `FOR UPDATE` (whose behaviour in D1's HTTP-based SQLite is
unclear) and relies purely on optimistic locking. Two concurrent reservations
for the same seat will produce exactly one winner.

**Idempotency**: The client generates a `reservation_id` (UUID). If the same
`reservation_id` is posted twice, the second call is a no-op — check for
existing reservation before attempting the update.

**Expiry cleanup** (corrected from v1):

```sql
-- Only touches rows that are actually reserved, using the partial index
UPDATE seat_maps
SET status = 'available',
    reserved_until = NULL,
    reservation_id = NULL,
    version = version + 1
WHERE status = 'reserved'
  AND reserved_until < datetime('now')
LIMIT 500;  -- batch size to keep transactions short
```

Run every 30 seconds (not 1 minute). The `LIMIT` prevents long-running
transactions that block writers. The partial index `idx_seats_reserved`
ensures this only scans active reservations, not the full table.


## 6. Data Retention

Seat maps are row-heavy. At 50 cinemas × 10 screens × 200 seats × 5
showtimes/day, that's ~1.5M seat rows per day, ~45M per month.

**Policy**:
- `seat_maps`: delete rows for showtimes older than 7 days (daily cleanup).
- `showtimes`: delete rows older than 30 days.
- `raw_scrapes`: delete rows older than 14 days (only needed for replay).
- `movies`: never deleted (small table).

Run as a daily cron in a separate `cleanup-worker`.


## 7. Deployment & Infrastructure

### 7.1. Workers

| Worker              | Trigger         | Purpose |
|---------------------|-----------------|---------|
| `scraper-worker`    | Cron (every 2h) | Scrape all chains |
| `etl-worker`        | Queue / flag    | Normalise scraped data |
| `api-worker`        | HTTP            | Public API |
| `cleanup-worker`    | Cron (every 30s)| Release expired reservations |
| `retention-worker`  | Cron (daily)    | Purge old rows |

### 7.2. D1 Binding

```toml
[[d1_databases]]
binding = "DB"
database_name = "cinema-aggregator"
database_id = "xxxx"
```

### 7.3. Environment Variables

| Variable            | Purpose |
|---------------------|---------|
| `TMDB_API_KEY`      | Movie metadata enrichment |
| `SCRAPER_CONFIG`    | JSON: chain URLs, selectors, browser-rendering flags |
| `SENTRY_DSN`        | Error tracking (optional) |
| `API_KEY`           | Internal service auth |
| `RATE_LIMIT_KV`     | KV namespace for rate limiting |

### 7.4. CI/CD

- `wrangler deploy` via GitHub Actions on push to `main`.
- Database migrations: `wrangler d1 execute cinema-aggregator --file=./migrations/xxx.sql`
  as a separate CI step before deploy.
- Staging environment: separate D1 database + Workers preview.


## 8. Monitoring & Resilience

| Concern                     | Approach |
|-----------------------------|----------|
| **Scraper health**          | Each scraper writes to `raw_scrapes`; alert if >3 consecutive failures for any chain |
| **API latency**             | Log P50/P95 per endpoint via `X-Request-Id`; tail with `wrangler tail` |
| **ETL failures**            | Rollback transaction, log to `etl_runs`, retry on next trigger |
| **Seat conflict rate**      | Track 409/total reservation ratio; >5% indicates load issues |
| **D1 query perf**           | `EXPLAIN QUERY PLAN` on slow queries; add targeted indexes |
| **TMDB API health**         | Log failure rate; if >10%, alert and rely on fuzzy matching |
| **Scraper overlap**         | `scraper_locks` table prevents duplicate runs; alert if lock held >4h |
| **D1 storage**              | Monitor total DB size weekly; retention cron keeps it in check |


## 9. Cost Estimates (100k DAU)

| Resource                              | Est. Monthly Cost |
|---------------------------------------|-------------------|
| Cloudflare Workers (API + scrapers)   | $5 – $20          |
| D1 (storage + reads)                  | $0 – $10          |
| KV + Cache API                        | $0 – $5           |
| Browser Rendering (if needed)         | $0 – $30          |
| TMDB API                              | Free (capped)     |
| **Total**                             | **~$10 – $65/mo** |

The upper bound assumes one chain requires browser rendering. Without it,
costs stay at the low end. D1's 5GB free storage and 5M free reads/month
cover most of the read-heavy workload; writes are the constrained resource.


## 10. Scaling Limits & Mitigations

| Limit                          | Realistic ceiling    | Mitigation |
|--------------------------------|----------------------|------------|
| D1 write TPS                   | 10–30 writes/sec     | Batch writes; offload bookings to regional DB if needed |
| D1 storage                     | 10 GB                | Retention policy (see §6) |
| D1 read throughput             | ~100 reads/sec       | Cache API absorbs 90%+ of reads |
| Worker CPU (per request)       | 30s wall time        | Keep transactions short; batch ETL in chunks |
| TMDB API rate limit            | ~40 req/sec          | KV cache (24h TTL); fallback to fuzzy matching |


## 11. Operational Playbook

1. **Scraper breaks** → fall back to last successful scrape for that chain
   (keep previous batch in `raw_scrapes`). Alert. Fix selectors.
2. **Website blocks IP** → Cloudflare Workers have rotating egress IPs by
   default. If targeted blocking occurs, add per-chain user-agent rotation.
3. **New chain joins** → implement the `Scraper` interface, add selectors to
   config, deploy. No other code changes.
4. **Data corruption** → set `etl_processed = 0` on affected `raw_scrapes`
   rows, re-trigger ETL. The raw data is always preserved.
5. **High read load** → increase Cache API TTL for `/movies` and `/showtimes`
   from 60s to 120s. Accept slight staleness.
6. **D1 write saturation** → if booking volume exceeds D1 write capacity,
   evaluate migrating the `seat_maps` table to a regional Postgres (Neon,
   Supabase) while keeping read-heavy tables in D1.
7. **TMDB API down** → ETL falls back to fuzzy matching. Movies are flagged
   `tmdb_enriched = 0`. Backfill when TMDB recovers.


## 12. Summary

This architecture is:

- **Decoupled** — scrapers, ETL, and API can evolve and deploy independently.
- **Cost-efficient** — leverages Cloudflare's free tiers; browser rendering is
  optional and gated.
- **Globally fast** — D1 read replicas + Worker edge execution + Cache API.
- **Resilient** — multi-layer scraping, transactional ETL with rollback,
  graceful degradation when TMDB is down.
- **Honest about limits** — D1 write TPS is the scaling ceiling; mitigations
  and an escape hatch (§10, §11.6) are planned upfront.

Estimated implementation time: 2–4 weeks for a single developer, with clear
interfaces and isolated components that can be built and tested independently.
