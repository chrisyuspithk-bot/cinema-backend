import type { ChainConfig } from "../../shared/normalise";
import { CheerioScraper } from "../cheerio";
import type { RawMovie } from "../../shared/types";

export const cinemacityConfig: ChainConfig = {
  name: "cinemacity",
  baseUrl: "https://www.cinemacity.com.hk",
  showtimesPath: "/en/ticketing",
  usesBrowserRendering: false,
  selectors: {
    movieList: ".movie-item, .film-item, .movie-box",
    movieTitle: ".movie-name, .film-name, h3",
    movieTitleZh: ".movie-name-zh, .chinese-name",
    moviePoster: ".movie-poster img, .poster img",
    movieYear: null,
    movieLink: "a[href*='movie'], a[href*='film'], a[href*='detail']",
    showtimeContainer: ".session, .showtime, .time-list",
    showtimeDate: ".date, .session-date",
    showtimeTime: ".time, .session-time, a.time-btn",
    showtimeTheater: ".cinema, .venue, .house",
    showtimePrice: ".price, .ticket-price",
    showtimeLanguage: ".lang, .language-tag",
    seatContainer: null,
  },
};

export class CinemaCityScraper extends CheerioScraper {
  constructor() {
    super(cinemacityConfig);
  }

  protected tryExtractEmbeddedJson(html: string): Record<string, unknown> | null {
    // Cinema City is simpler — likely server-rendered with some inline data
    const patterns = [
      /var\s+filmData\s*=\s*(\[.+?\]);/s,
      /var\s+movieList\s*=\s*(\[.+?\]);/s,
      /"films"\s*:\s*(\[.+?\])/s,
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
    return null;
  }

  protected async extractMoviesFromJson(
    data: Record<string, unknown>
  ): Promise<RawMovie[]> {
    const films = Array.isArray(data) ? data : (data as Record<string, unknown>)?.films;
    if (!Array.isArray(films)) return [];
    return films.map((f: Record<string, unknown>) => ({
      chain_name: "cinemacity",
      external_movie_id: String(
        f.id ?? f.filmId ?? f.movieId ?? f.code ?? ""
      ),
      title_en: String(f.name ?? f.title ?? f.titleEn ?? ""),
      title_zh: (f.titleZh ?? f.nameZh ?? f.chineseName ?? null) as string | null,
      year: (f.year ?? f.releaseYear ?? null) as number | null,
      poster_url: (f.poster ?? f.posterUrl ?? f.image ?? null) as string | null,
      synopsis: (f.synopsis ?? f.description ?? null) as string | null,
      genre: Array.isArray(f.genre) ? f.genre as string[] : null,
      duration_minutes: (f.duration ?? f.runtime ?? null) as number | null,
      language: (f.language ?? null) as string | null,
    }));
  }
}
