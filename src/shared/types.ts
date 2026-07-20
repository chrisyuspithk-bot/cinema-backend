// ── Raw scraped data interfaces ──

export interface RawMovie {
  chain_name: string;
  external_movie_id: string;
  title_en: string;
  title_zh: string | null;
  year: number | null;
  poster_url: string | null;
  synopsis: string | null;
  genre: string[] | null;
  duration_minutes: number | null;
  language: string | null;
}

export interface RawShowtime {
  chain_name: string;
  external_movie_id: string;
  external_showtime_id: string;
  theater: string;
  screen: string | null;
  start_time: string; // ISO 8601
  end_time: string | null;
  price: number | null;
  language: string | null;
  subtitles: string[] | null;
  booking_url: string | null;
}

export interface RawSeatMap {
  chain_name: string;
  external_showtime_id: string;
  rows: RawSeatRow[];
}

export interface RawSeatRow {
  row_label: string;
  seats: RawSeat[];
}

export interface RawSeat {
  seat_number: number;
  status: "available" | "booked" | "unavailable" | "reserved";
  type: string | null; // "standard", "vip", "wheelchair", "couple"
}

export interface RawScrapeResult {
  chain_name: string;
  scraped_at: string;
  movies: RawMovie[];
  showtimes: RawShowtime[];
  seat_maps: RawSeatMap[];
  errors: string[];
}

// ── Normalised / unified interfaces ──

export interface Movie {
  unified_movie_id: string;
  tmdb_id: number | null;
  title_en: string;
  title_zh: string | null;
  year: number | null;
  genre: string | null; // JSON array string
  poster_url: string | null;
  synopsis: string | null;
  tmdb_enriched: number; // 0 | 1
  created_at: string;
  updated_at: string;
}

export interface MovieMapping {
  chain_name: string;
  external_movie_id: string;
  unified_movie_id: string;
  confidence: number;
}

export interface Showtime {
  showtime_id: string;
  unified_movie_id: string;
  chain_name: string;
  theater: string;
  screen: string | null;
  start_time: string;
  end_time: string | null;
  price: number | null;
  language: string | null;
  subtitles: string | null; // JSON array string
  scraped_at: string;
}

export interface SeatMapEntry {
  showtime_id: string;
  row_label: string;
  seat_number: number;
  status: "available" | "reserved" | "booked" | "unavailable";
  reserved_until: string | null;
  reservation_id: string | null;
  version: number;
}

// ── API request/response types ──

export interface ApiResponse<T> {
  data: T;
  meta: {
    page?: number;
    per_page?: number;
    total?: number;
  };
  error: string | null;
}

export interface ReservationRequest {
  showtime_id: string;
  seats: { row_label: string; seat_number: number }[];
  reservation_id: string; // client-generated idempotency key
}

export interface BookingRequest {
  reservation_id: string;
}

export interface MovieListQuery {
  page?: number;
  per_page?: number;
  genre?: string;
  date?: string; // YYYY-MM-DD filter for movies with showtimes on this date
}

export interface ShowtimeListQuery {
  movie_id?: string;
  theater?: string;
  date_from?: string;
  date_to?: string;
  chain?: string;
  page?: number;
  per_page?: number;
}

// ── Environment bindings ──

export interface Env {
  DB: D1Database;
  CACHE_KV: KVNamespace;
  BROWSER?: unknown; // Cloudflare Browser Rendering (puppeteer binding)
  ENVIRONMENT: string;
  TMDB_API_KEY: string;
  SCRAPER_CONFIG?: string;
  SENTRY_DSN?: string;
}
