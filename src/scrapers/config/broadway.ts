import type { ChainConfig } from "../../shared/normalise";
import { CheerioScraper } from "../cheerio";
import type { RawMovie, RawShowtime, RawSeatMap } from "../../shared/types";

export const broadwayConfig: ChainConfig = {
  name: "broadway",
  baseUrl: "https://www.cinema.com.hk",
  showtimesPath: "/en/movie/ticketing",
  usesBrowserRendering: true, // Next.js CSR — renders movie cards, cinema links, session times
  selectors: {
    movieList: "a[href*='/en/movie/']",
    movieTitle: "",  // text content of the <a> itself
    movieTitleZh: null,
    moviePoster: "img[alt*='poster'], img[loading]",
    movieYear: null,
    movieLink: "a[href*='/en/movie/']",
    showtimeContainer: "[href*='/cinema/']",
    showtimeDate: null,
    showtimeTime: null,
    showtimeTheater: null,
    showtimePrice: null,
    showtimeLanguage: null,
    seatContainer: null,
  },
};

export class BroadwayScraper extends CheerioScraper {
  constructor() {
    super(broadwayConfig);
  }

  // Broadway requires browser rendering; these are only used post-render
  async extractMovies(): Promise<RawMovie[]> { return []; }
  async extractShowtimes(): Promise<RawShowtime[]> { return []; }
  async extractSeatMaps(): Promise<RawSeatMap[]> { return []; }
}
