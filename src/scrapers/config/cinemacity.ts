import type { ChainConfig } from "../../shared/normalise";
import { CheerioScraper } from "../cheerio";
import type { RawMovie, RawShowtime, RawSeatMap } from "../../shared/types";

export const cinemacityConfig: ChainConfig = {
  name: "cinemacity",
  baseUrl: "https://www.cinemacity.com.hk",
  showtimesPath: "/en/ticketing",
  usesBrowserRendering: true, // Ice.js SPA (Alibaba CDN) — fully client-side rendered
  selectors: {
    movieList: ".movie-item, .film-item, [class*='movie']",
    movieTitle: "h2, h3, .title",
    movieTitleZh: ".title-zh, .chinese",
    moviePoster: "img[src*='poster'], img[src*='film']",
    movieYear: null,
    movieLink: "a[href*='movie'], a[href*='film']",
    showtimeContainer: ".session, .showtime-list",
    showtimeDate: ".date",
    showtimeTime: ".time",
    showtimeTheater: ".cinema, .venue",
    showtimePrice: ".price",
    showtimeLanguage: ".lang",
    seatContainer: null,
  },
};

export class CinemaCityScraper extends CheerioScraper {
  constructor() {
    super(cinemacityConfig);
  }

  // Cinema City requires browser rendering; these are only used post-render
  async extractMovies(): Promise<RawMovie[]> { return []; }
  async extractShowtimes(): Promise<RawShowtime[]> { return []; }
  async extractSeatMaps(): Promise<RawSeatMap[]> { return []; }
}
