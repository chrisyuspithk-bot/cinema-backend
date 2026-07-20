import { BaseScraper } from "./base";
import type { ChainConfig } from "../shared/normalise";
import type { RawMovie, RawShowtime, RawSeatMap } from "../shared/types";

/**
 * Cheerio-based scraper using CSS selectors.
 * Extends BaseScraper with a lightweight HTML parser that works in Workers.
 *
 * We avoid the `cheerio` npm package (too heavy for Workers) and instead
 * use a minimal DOM-like API built on regex + string manipulation.
 */

interface SimpleElement {
  text(): string;
  attr(name: string): string | null;
  find(selector: string): SimpleElement[];
  html(): string;
}

class CheerioLike {
  private html: string;

  constructor(html: string) {
    this.html = html;
  }

  find(selector: string): SimpleElement[] {
    const results: SimpleElement[] = [];
    const tagMatch = selector.match(/^([a-zA-Z0-9-]+)/);
    const classMatch = selector.match(/\.([a-zA-Z0-9_-]+)/g);
    const attrMatch = selector.match(/\[([a-zA-Z0-9_-]+)\*?=["']?(.+?)["']?\]/);

    if (!tagMatch) return results;

    const tagName = tagMatch[1];
    const classes = classMatch ? classMatch.map((c) => c.slice(1)) : [];

    // Build a regex to match the tag with optional attributes
    const tagPattern = new RegExp(
      `<${tagName}[^>]*>(.*?)<\\/${tagName}>`,
      "gs"
    );

    let match: RegExpExecArray | null;
    while ((match = tagPattern.exec(this.html)) !== null) {
      const fullTag = match[0];
      const content = match[1];

      // Filter by class
      if (classes.length > 0) {
        const classAttr = fullTag.match(/class=["']([^"']+)["']/);
        if (!classAttr) continue;
        const elClasses = classAttr[1].split(/\s+/);
        if (!classes.every((c) => elClasses.includes(c))) continue;
      }

      // Filter by attribute
      if (attrMatch) {
        const attrName = attrMatch[1];
        const attrValue = attrMatch[2];
        const attrInTag = fullTag.match(
          new RegExp(`${attrName}=["']([^"']+)["']`)
        );
        if (!attrInTag) continue;
        if (selector.includes("*=")) {
          if (!attrInTag[1].includes(attrValue)) continue;
        } else {
          if (attrInTag[1] !== attrValue) continue;
        }
      }

      results.push(this.createElement(fullTag, content));
    }

    return results;
  }

  private createElement(fullTag: string, content: string): SimpleElement {
    return {
      text(): string {
        return content.replace(/<[^>]+>/g, "").trim();
      },
      attr(name: string): string | null {
        const re = new RegExp(`${name}=["']([^"']+)["']`);
        const m = fullTag.match(re);
        return m ? m[1] : null;
      },
      find(selector: string): SimpleElement[] {
        // Search within this element only
        const sub = new CheerioLike(content);
        return sub.find(selector);
      },
      html(): string {
        return content;
      },
    };
  }
}

export class CheerioScraper extends BaseScraper {
  constructor(config: ChainConfig) {
    super(config);
  }

  protected $(html: string): CheerioLike {
    return new CheerioLike(html);
  }

  async extractMovies(
    html: string,
    _url: string
  ): Promise<RawMovie[]> {
    const $ = this.$(html);
    const items = $.find(this.config.selectors.movieList);

    return items.map((item) => {
      const titleEl = item.find(this.config.selectors.movieTitle)[0];
      const titleEn = titleEl ? titleEl.text() : "";

      let titleZh: string | null = null;
      if (this.config.selectors.movieTitleZh) {
        const zhEl = item.find(this.config.selectors.movieTitleZh)[0];
        titleZh = zhEl ? zhEl.text() || null : null;
      }

      const linkEl = item.find(this.config.selectors.movieLink)[0];
      const href = linkEl ? linkEl.attr("href") ?? "" : "";
      const idFromUrl = href.split("/").filter(Boolean).pop() ?? titleEn;

      let posterUrl: string | null = null;
      if (this.config.selectors.moviePoster) {
        const imgEl = item.find(this.config.selectors.moviePoster)[0];
        posterUrl = imgEl ? imgEl.attr("src") : null;
      }

      return {
        chain_name: this.config.name,
        external_movie_id: idFromUrl,
        title_en: titleEn,
        title_zh: titleZh,
        year: null,
        poster_url: posterUrl,
        synopsis: null,
        genre: null,
        duration_minutes: null,
        language: null,
      };
    });
  }

  async extractShowtimes(
    html: string,
    movies: RawMovie[],
    _url: string
  ): Promise<RawShowtime[]> {
    const $ = this.$(html);
    const movieMap = new Map(movies.map((m) => [m.external_movie_id, m]));
    const results: RawShowtime[] = [];

    // Strategy: find showtime containers, try to associate with movies
    const containers = $.find(this.config.selectors.showtimeContainer);

    for (const container of containers) {
      const dateEl = this.config.selectors.showtimeDate
        ? container.find(this.config.selectors.showtimeDate)[0]
        : null;
      const dateText = dateEl ? dateEl.text() : "";

      const timeEls = this.config.selectors.showtimeTime
        ? container.find(this.config.selectors.showtimeTime)
        : [];
      const theaterEls = this.config.selectors.showtimeTheater
        ? container.find(this.config.selectors.showtimeTheater)
        : [];

      for (let i = 0; i < timeEls.length; i++) {
        const timeText = timeEls[i]?.text() ?? "";
        const theater =
          theaterEls[i]?.text() ??
          theaterEls[0]?.text() ??
          "Unknown";

        // Try to associate with a movie — find the closest movie title above
        const movieTitleEl = container.find(this.config.selectors.movieTitle)[0];
        const titleText = movieTitleEl ? movieTitleEl.text() : "";

        const movie = [...movieMap.values()].find(
          (m) => m.title_en && titleText.includes(m.title_en.slice(0, 10))
        );

        if (!movie) continue;

        const showtimeId = `${movie.external_movie_id}-${theater}-${dateText}-${timeText}`;

        let price: number | null = null;
        if (this.config.selectors.showtimePrice) {
          const priceEl = container.find(this.config.selectors.showtimePrice)[0];
          if (priceEl) {
            const priceText = priceEl.text();
            const priceMatch = priceText.match(/[\d.]+/);
            price = priceMatch ? parseFloat(priceMatch[0]) : null;
          }
        }

        results.push({
          chain_name: this.config.name,
          external_movie_id: movie.external_movie_id,
          external_showtime_id: showtimeId,
          theater,
          screen: null,
          start_time: `${dateText}T${timeText}:00`,
          end_time: null,
          price,
          language: null,
          subtitles: null,
          booking_url: null,
        });
      }
    }

    return results;
  }

  async extractSeatMaps(
    _html: string,
    _showtimes: RawShowtime[],
    _url: string
  ): Promise<RawSeatMap[]> {
    // Seat maps are usually loaded via XHR after clicking a showtime.
    // For initial scrape, we skip seat extraction — they're fetched on-demand
    // when a user views a specific showtime's seats.
    return [];
  }
}
