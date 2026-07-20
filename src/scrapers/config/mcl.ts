import type { ChainConfig } from "../../shared/normalise";
import { CheerioScraper } from "../cheerio";
import type { RawMovie } from "../../shared/types";

export const mclConfig: ChainConfig = {
  name: "mcl",
  baseUrl: "https://www.mclcinema.com",
  showtimesPath: "/NowShowing.aspx",
  usesBrowserRendering: false,
  selectors: {
    movieList: ".movie-item, .film-box, .now-showing-item",
    movieTitle: ".movie-name, .film-title, h4",
    movieTitleZh: ".movie-name-zh",
    moviePoster: ".movie-poster img, .poster img",
    movieYear: null,
    movieLink: "a[href*='Movie'], a[href*='film']",
    showtimeContainer: ".session-list, .showtime-table, table.showtime",
    showtimeDate: ".date, td.date",
    showtimeTime: ".time, td.time, a.session",
    showtimeTheater: ".cinema, td.cinema, .house-name",
    showtimePrice: ".price, td.price",
    showtimeLanguage: ".lang",
    seatContainer: null,
  },
};

export class MCLScraper extends CheerioScraper {
  constructor() {
    super(mclConfig);
  }

  protected tryExtractEmbeddedJson(html: string): Record<string, unknown> | null {
    // MCL uses ASP.NET; look for inline scripts with movie data
    const patterns = [
      /var\s+movies\s*=\s*(\[.+?\]);/s,
      /var\s+filmList\s*=\s*(\[.+?\]);/s,
      /"movies"\s*:\s*(\[.+?\])/s,
      /<script[^>]*>\s*(?:var|let|const)\s+\w+\s*=\s*({.+?})\s*<\/script>/s,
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
      chain_name: "mcl",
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
