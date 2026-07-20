# Cinema Backend — HK Movie Showtime Aggregator

A Cloudflare Workers + D1 backend that aggregates movie showtimes from Hong Kong cinema chains.

## Chains Supported

| Chain | Status | Method |
|-------|--------|--------|
| **MCL** | ✅ Working | REST API (OpenAPI) — 68 movies, 1,747 showtimes |
| **Broadway** | ✅ Ready (needs Cloudflare BR) | Browser Rendering — Next.js CSR, confirmed renders in browser |
| **Emperor** | ✅ Ready (needs Cloudflare BR) | Browser Rendering — Ice.js SPA on Alibaba CDN |
| **Cinema City** | ✅ Ready (needs Cloudflare BR) | Browser Rendering — Ice.js SPA, same framework as Emperor |

> **Browser Rendering**: Broadway, Emperor, and Cinema City are all client-side rendered SPAs that require a browser to execute JavaScript. Set up a [Cloudflare Browser Rendering](https://developers.cloudflare.com/browser-rendering/) binding (`env.BROWSER`) in `wrangler.toml` to enable these scrapers. Without it, they'll gracefully report "Browser rendering not available".

## Architecture

```
Scraper Worker (cron 2h) → D1 raw_scrapes → ETL Worker (cron 5m) → D1 unified tables
                                                          ↓
                                                   TMDB enrichment
                                                          ↓
                                              API Worker (Hono) ← KV cache
```

## Quick Start

```bash
npm install
npx wrangler d1 execute cinema-aggregator --local --file=migrations/001_schema.sql
npx tsc --noEmit                 # verify compilation
```

## Test MCL Scraper Locally

```bash
npx tsx --eval "
import { MCLScraper } from './src/scrapers/config/mcl';
const r = await new MCLScraper().scrape();
console.log('Movies:', r.movies.length, 'Showtimes:', r.showtimes.length);
"
```

Current MCL results: **68 movies, ~1,700 showtimes** across 14 cinemas (full scrape ~2 min).

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/movies` | List movies (pagination, filters) |
| GET | `/api/v1/movies/:id` | Movie detail + showtimes |
| GET | `/api/v1/showtimes` | Query by movie, theater, date |
| GET | `/api/v1/showtimes/:id/seats` | Seat map |
| POST | `/api/v1/reservations` | Hold seats (5 min) |
| POST | `/api/v1/bookings` | Confirm booking |
| DELETE | `/api/v1/reservations/:id` | Release hold |

## Deploy

```bash
# Create D1 database
npx wrangler d1 create cinema-aggregator
# Update wrangler.toml with database_id

# Run migration
npx wrangler d1 execute cinema-aggregator --remote --file=migrations/001_schema.sql

# Deploy
npx wrangler deploy                    # API worker
npx wrangler deploy -e production      # all workers
```

Set `TMDB_API_KEY` secret before deploying ETL worker:
```bash
npx wrangler secret put TMDB_API_KEY
```

## Project Structure

```
src/
├── shared/          # Types, ULID, title normalisation
├── scrapers/        # Chain-specific scrapers
│   └── config/      # Broadway, MCL, Emperor, CinemaCity
├── etl/             # Dedup, TMDB enrichment, upsert
├── api/             # Hono routes (movies, showtimes, reservations, bookings)
└── cleanup/         # Expired reservations, data retention
migrations/          # D1 SQL schema
```
