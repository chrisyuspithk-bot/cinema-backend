import type { ChainConfig } from "../../shared/normalise";
import { CheerioScraper } from "../cheerio";
import type { RawMovie, RawShowtime, RawSeatMap } from "../../shared/types";

export const emperorConfig: ChainConfig = {
  name: "emperor",
  baseUrl: "https://www.emperorcinemas.com",
  showtimesPath: "/en/movie/now-showing",
  usesBrowserRendering: true, // Emperor is React/SPA — needs JS rendering
  selectors: {
    movieList: ".movie-item, .film-card, [class*='MovieCard']",
    movieTitle: ".movie-title, [class*='title'], h3",
    movieTitleZh: ".movie-title-zh, [class*='titleZh']",
    moviePoster: "img[class*='poster'], .movie-poster img",
    movieYear: null,
    movieLink: "a[href*='/movie/'], a[href*='/film/']",
    showtimeContainer: ".session-list, [class*='ShowtimeList'], .showtimes",
    showtimeDate: ".date, [class*='date']",
    showtimeTime: ".time, [class*='time'], button[class*='session']",
    showtimeTheater: ".cinema, [class*='cinema'], [class*='venue']",
    showtimePrice: ".price, [class*='price']",
    showtimeLanguage: ".lang, [class*='lang']",
    seatContainer: "[class*='SeatMap'], .seat-map, .seating",
  },
};

export class EmperorScraper extends CheerioScraper {
  constructor() {
    super(emperorConfig);
  }

  protected tryExtractEmbeddedJson(html: string): Record<string, unknown> | null {
    // Emperor loads data via XHR — check for __NEXT_DATA__ or inline state
    const patterns = [
      /window\.__NEXT_DATA__\s*=\s*({.+?});/s,
      /"initialState"\s*:\s*({.+?})\s*}/s,
      /"films"\s*:\s*(\[.+?\])\s*[,}]/s,
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m) {
        try {
          return JSON.parse(m[1]);
        } catch {
          continue;
        }
      }
    }

    // Also check for API response embedded in script tags
    const apiMatch = html.match(
      /"apiData"\s*:\s*(\[?\{"filmList.+?\}\]?)\s*[,}]/s
    );
    if (apiMatch) {
      try {
        return JSON.parse(apiMatch[1]);
      } catch {
        // not valid
      }
    }
    return null;
  }

  protected async extractMoviesFromJson(
    data: Record<string, unknown>
  ): Promise<RawMovie[]> {
    const films =
      (data.props as { pageProps?: { films?: unknown[] } } | undefined)?.pageProps?.films ??
      (data as Record<string, unknown>).films ??
      (Array.isArray(data) ? data : null);
    if (!Array.isArray(films)) return [];
    return films.map((f: Record<string, unknown>) => ({
      chain_name: "emperor",
      external_movie_id: String(
        f.id ?? f.filmId ?? f.movieId ?? f.slug ?? ""
      ),
      title_en: String(f.name ?? f.title ?? f.titleEn ?? ""),
      title_zh: (f.titleZh ?? f.nameZh ?? f.chineseTitle ?? null) as string | null,
      year: (f.year ?? f.releaseYear ?? null) as number | null,
      poster_url: (f.poster ?? f.posterUrl ?? f.image ?? null) as string | null,
      synopsis: (f.synopsis ?? f.description ?? null) as string | null,
      genre: Array.isArray(f.genre) ? f.genre as string[] : null,
      duration_minutes: (f.duration ?? f.runtime ?? null) as number | null,
      language: (f.language ?? null) as string | null,
    }));
  }

  async extractSeatMaps(
    html: string,
    showtimes: RawShowtime[],
    _url: string
  ): Promise<RawSeatMap[]> {
    // Emperor loads seat data via API. After rendering with Browser Rendering,
    // we look for seat configuration data in the rendered HTML.
    const seatPatterns = [
      /"seatData"\s*:\s*(\[.+?\])/s,
      /"seatMap"\s*:\s*({.+?})\s*[,}]/s,
      /"seats"\s*:\s*(\[.+?\])/s,
    ];

    for (const pattern of seatPatterns) {
      const m = html.match(pattern);
      if (m) {
        try {
          const seatData = JSON.parse(m[1]);
          return this.parseSeatData(seatData, showtimes);
        } catch {
          continue;
        }
      }
    }

    return [];
  }

  private parseSeatData(
    data: unknown,
    showtimes: RawShowtime[]
  ): RawSeatMap[] {
    if (!Array.isArray(data) || showtimes.length === 0) return [];

    // Each showtime gets the same seat template
    return showtimes.map((st) => {
      const rows: RawSeatMap["rows"] = [];

      if (Array.isArray(data)) {
        for (const row of data) {
          if (row && typeof row === "object" && "row" in row) {
            const r = row as Record<string, unknown>;
            rows.push({
              row_label: String(r.row ?? r.label ?? r.row_label ?? ""),
              seats: Array.isArray(r.seats)
                ? r.seats.map((s: Record<string, unknown>) => ({
                    seat_number: Number(s.number ?? s.seatNumber ?? s.id ?? 0),
                    status: (s.status as RawSeatMap["rows"][0]["seats"][0]["status"]) ?? "available",
                    type: (s.type ?? null) as string | null,
                  }))
                : [],
            });
          }
        }
      }

      return {
        chain_name: "emperor",
        external_showtime_id: st.external_showtime_id,
        rows,
      };
    });
  }
}
