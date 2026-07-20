import { BaseScraper } from "../base";
import type { ChainConfig } from "../../shared/normalise";
import type { RawMovie, RawShowtime, RawSeatMap } from "../../shared/types";

export const mclConfig: ChainConfig = {
  name: "mcl",
  baseUrl: "https://www.mclcinema.com",
  showtimesPath: "/MCLOpenAPI/en-US/NowShowing/www",
  usesBrowserRendering: false,
  selectors: {
    movieList: "", movieTitle: "", movieTitleZh: null, moviePoster: null,
    movieYear: null, movieLink: "",
    showtimeContainer: "", showtimeDate: "", showtimeTime: "",
    showtimeTheater: "", showtimePrice: null, showtimeLanguage: null,
    seatContainer: null,
  },
};

interface MclMovie {
  MovieSetID: number;
  MovieName: string;
  Category: string;
  Duration: number;
  Rating: string;
  MovieStatus: string;
  ShowDate: string;
  Poster: string;
  Languages: string[];
}

interface MclVersion {
  MovieDetailID: number;
  MovieSetID: number;
  VersionName: string;
  Format: string;
  Language: string;
  ShowDate: string;
}

interface MclSession {
  SessionID: number;
  CinemaCodeID: string;
  ScreenName: string;
  SessionDateTime: string;
  Time: string;
  AdultPrice: string;
  StudentPrice: string;
  ChildPrice: string;
  SeniorPrice: string;
  OccupiedSeatsInPercent: number;
}

interface MclSessionResponse {
  MovieDetailID: number;
  MovieSetID: number;
  VersionName: string;
  Format: string;
  Language: string;
  MovieSessions: MclSession[];
}

export class MCLScraper extends BaseScraper {
  private apiBase = "https://www.mclcinema.com/MCLOpenAPI/en-US";

  constructor() {
    super(mclConfig);
  }

  // Not used — MCL uses OpenAPI directly
  async extractMovies(): Promise<RawMovie[]> { return []; }
  async extractShowtimes(): Promise<RawShowtime[]> { return []; }
  async extractSeatMaps(): Promise<RawSeatMap[]> { return []; }

  async scrape() {
    try {
      return await this.scrapeViaApi();
    } catch {
      // Fall back to base scraper if API fails
      return super.scrape();
    }
  }

  private async scrapeViaApi() {
    const result = {
      chain_name: "mcl" as const,
      scraped_at: new Date().toISOString(),
      movies: [] as RawMovie[],
      showtimes: [] as RawShowtime[],
      seat_maps: [] as RawSeatMap[],
      errors: [] as string[],
    };

    // 1. Fetch all cinemas
    const cinemasRes = await fetch(`${this.apiBase}/Cinemas`);
    const cinemas = await cinemasRes.json<{ CinemaCodeID: string; CinemaName: string }[]>();
    const cinemaMap = new Map(cinemas.map((c) => [c.CinemaCodeID, c.CinemaName]));
    console.log(`[mcl] Found ${cinemas.length} cinemas`);

    // 2. Fetch now-showing movies
    const moviesRes = await fetch(`${this.apiBase}/NowShowing/www`);
    const apiMovies = await moviesRes.json<MclMovie[]>();
    console.log(`[mcl] Found ${apiMovies.length} movies`);

    result.movies = apiMovies.map((m) => ({
      chain_name: "mcl",
      external_movie_id: String(m.MovieSetID),
      title_en: m.MovieName,
      title_zh: null,
      year: null,
      poster_url: m.Poster ? `https://cdn.mclcinema.com/MovieMedia/${m.Poster}` : null,
      synopsis: null,
      genre: [m.Category].filter(Boolean),
      duration_minutes: m.Duration,
      language: m.Languages?.join("; ") ?? null,
    }));

    // 3. For each movie, get versions, then sessions per version
    const CONCURRENCY = 8;
    const versionTasks: Array<() => Promise<void>> = [];

    for (const movie of apiMovies) {
      for (const cinema of cinemas) {
        versionTasks.push(async () => {
          try {
            const vUrl = `${this.apiBase}/MovieDetails/www/${movie.MovieSetID}/Cinema/${cinema.CinemaCodeID}`;
            const vRes = await fetch(vUrl);
            const versions = await vRes.json<MclVersion[]>();
            if (!Array.isArray(versions)) return;

            // For each version at this cinema, get actual sessions
            for (const ver of versions) {
              try {
                const sUrl = `${this.apiBase}/MovieDetail/www/Movie/${movie.MovieSetID}/Version/${ver.MovieDetailID}/Cinema/${cinema.CinemaCodeID}`;
                const sRes = await fetch(sUrl);
                const sessionData = await sRes.json<MclSessionResponse>();

                if (sessionData.MovieSessions) {
                  for (const s of sessionData.MovieSessions) {
                    const cinemaName = cinemaMap.get(s.CinemaCodeID) ?? cinema.CinemaCodeID;
                    result.showtimes.push({
                      chain_name: "mcl",
                      external_movie_id: String(movie.MovieSetID),
                      external_showtime_id: String(s.SessionID),
                      theater: cinemaName,
                      screen: s.ScreenName,
                      start_time: s.SessionDateTime,
                      end_time: null,
                      price: Number(s.AdultPrice) || null,
                      language: sessionData.Language,
                      subtitles: null,
                      booking_url: null,
                    });
                  }
                }
              } catch {
                // Version detail failed — skip
              }
            }
          } catch {
            // Version list failed — skip
          }
        });
      }
    }

    // Run in batches
    for (let i = 0; i < versionTasks.length; i += CONCURRENCY) {
      await Promise.all(versionTasks.slice(i, i + CONCURRENCY).map((t) => t()));
      if (i % 200 === 0) console.log(`[mcl] Progress: ${i}/${versionTasks.length}`);
    }

    console.log(`[mcl] Total showtimes: ${result.showtimes.length}`);
    return result;
  }
}
