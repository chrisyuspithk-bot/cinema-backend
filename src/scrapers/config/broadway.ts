import type { ChainConfig } from "../../shared/normalise";
import { CheerioScraper } from "../cheerio";
import type { RawMovie } from "../../shared/types";

export const broadwayConfig: ChainConfig = {
  name: "broadway",
  baseUrl: "https://www.cinema.com.hk",
  showtimesPath: "/en/movie/now-showing",
  usesBrowserRendering: false,
  selectors: {
    movieList: ".movie-item, .film-list > li, .movie-card",
    movieTitle: ".movie-title, .film-name, h3",
    movieTitleZh: ".movie-title-zh, .film-name-zh",
    moviePoster: ".movie-poster img, .film-poster img",
    movieYear: null,
    movieLink: "a.movie-link, a.film-link, a[href*='/en/movie/']",
    showtimeContainer: ".showtime-list, .session-list",
    showtimeDate: ".date, .session-date",
    showtimeTime: ".time, .session-time",
    showtimeTheater: ".cinema-name, .theater-name",
    showtimePrice: ".price, .ticket-price",
    showtimeLanguage: ".lang, .language",
    seatContainer: null,
  },
};

export class BroadwayScraper extends CheerioScraper {
  constructor() {
    super(broadwayConfig);
  }

  protected tryExtractEmbeddedJson(html: string): Record<string, unknown> | null {
    // Broadway embeds film data in __NEXT_DATA__ or similar
    const patterns = [
      /window\.__NEXT_DATA__\s*=\s*({.+?});/s,
      /window\.__INITIAL_STATE__\s*=\s*({.+?});/s,
      /"filmData"\s*:\s*(\[.+?\])/s,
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

    // Try finding JSON-LD structured data
    const ldMatch = html.match(
      /<script type="application\/ld\+json">(.+?)<\/script>/s
    );
    if (ldMatch) {
      try {
        return JSON.parse(ldMatch[1]);
      } catch {
        // not valid JSON
      }
    }
    return null;
  }

  protected async extractMoviesFromJson(
    data: Record<string, unknown>
  ): Promise<RawMovie[]> {
    // Try common paths for Broadway data
    const films =
      (data.props as { pageProps?: { films?: unknown[] } } | undefined)?.pageProps?.films ??
      (data as Record<string, unknown>).filmData ??
      (data as Record<string, unknown>).films;
    if (!Array.isArray(films)) return [];
    return films.map((f: Record<string, unknown>) => ({
      chain_name: "broadway",
      external_movie_id: String(f.id ?? f.filmId ?? f.slug),
      title_en: String(f.name ?? f.title ?? f.titleEn ?? ""),
      title_zh: (f.titleZh ?? f.nameZh ?? null) as string | null,
      year: (f.year ?? f.releaseYear ?? null) as number | null,
      poster_url: (f.poster ?? f.posterUrl ?? null) as string | null,
      synopsis: (f.synopsis ?? f.description ?? null) as string | null,
      genre: Array.isArray(f.genre) ? f.genre as string[] : null,
      duration_minutes: (f.duration ?? f.runtime ?? null) as number | null,
      language: (f.language ?? null) as string | null,
    }));
  }
}
