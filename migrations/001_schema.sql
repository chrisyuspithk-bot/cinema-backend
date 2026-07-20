-- Canonical movie catalog (TMDB-enriched)
CREATE TABLE IF NOT EXISTS movies (
    unified_movie_id  TEXT PRIMARY KEY,
    tmdb_id           INTEGER,
    title_en          TEXT NOT NULL,
    title_zh          TEXT,
    year              INTEGER,
    genre             TEXT,
    poster_url        TEXT,
    synopsis          TEXT,
    tmdb_enriched     INTEGER DEFAULT 0,
    created_at        TEXT DEFAULT (datetime('now')),
    updated_at        TEXT DEFAULT (datetime('now'))
);

-- Chain-specific IDs linked to unified movie
CREATE TABLE IF NOT EXISTS movie_mappings (
    chain_name        TEXT NOT NULL,
    external_movie_id TEXT NOT NULL,
    unified_movie_id  TEXT NOT NULL,
    confidence        REAL NOT NULL,
    PRIMARY KEY (chain_name, external_movie_id)
);

-- Showtimes
CREATE TABLE IF NOT EXISTS showtimes (
    showtime_id       TEXT PRIMARY KEY,
    unified_movie_id  TEXT NOT NULL,
    chain_name        TEXT NOT NULL,
    theater           TEXT NOT NULL,
    screen            TEXT,
    start_time        TEXT NOT NULL,
    end_time          TEXT,
    price             REAL,
    language          TEXT,
    subtitles         TEXT,
    scraped_at        TEXT NOT NULL
);

-- Seats: one row per seat per showtime
CREATE TABLE IF NOT EXISTS seat_maps (
    showtime_id       TEXT NOT NULL,
    row_label         TEXT NOT NULL,
    seat_number       INTEGER NOT NULL,
    status            TEXT NOT NULL DEFAULT 'available',
    reserved_until    TEXT,
    reservation_id    TEXT,
    version           INTEGER DEFAULT 1,
    PRIMARY KEY (showtime_id, row_label, seat_number)
);

-- Raw scraped data audit trail
CREATE TABLE IF NOT EXISTS raw_scrapes (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    chain_name        TEXT NOT NULL,
    scraped_at        TEXT NOT NULL DEFAULT (datetime('now')),
    data_json         TEXT NOT NULL,
    etl_processed     INTEGER DEFAULT 0,
    error_log        TEXT
);

-- Prevent overlapping scraper runs
CREATE TABLE IF NOT EXISTS scraper_locks (
    chain_name        TEXT PRIMARY KEY,
    started_at        TEXT NOT NULL,
    worker_id         TEXT NOT NULL
);

-- ETL run tracking
CREATE TABLE IF NOT EXISTS etl_runs (
    run_id            TEXT PRIMARY KEY,
    started_at        TEXT NOT NULL,
    completed_at      TEXT,
    records_processed INTEGER,
    status            TEXT DEFAULT 'running'
);

-- ── Indexes ──

CREATE INDEX IF NOT EXISTS idx_showtimes_movie_time
    ON showtimes(unified_movie_id, start_time);
CREATE INDEX IF NOT EXISTS idx_showtimes_chain_time
    ON showtimes(chain_name, start_time);
CREATE INDEX IF NOT EXISTS idx_showtimes_date
    ON showtimes(start_time);
CREATE INDEX IF NOT EXISTS idx_seats_showtime_status
    ON seat_maps(showtime_id, status);
CREATE INDEX IF NOT EXISTS idx_seats_reserved
    ON seat_maps(reserved_until) WHERE status = 'reserved';
CREATE INDEX IF NOT EXISTS idx_mappings_unified
    ON movie_mappings(unified_movie_id);
CREATE INDEX IF NOT EXISTS idx_raw_scrapes_chain_ts
    ON raw_scrapes(chain_name, scraped_at);
