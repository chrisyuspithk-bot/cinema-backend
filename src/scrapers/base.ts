import type {
  RawMovie,
  RawShowtime,
  RawSeatMap,
  RawScrapeResult,
  Env,
} from "../shared/types";
import type { ChainConfig } from "../shared/normalise";

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 2000;

async function fetchWithRetry(
  url: string,
  attempts = MAX_RETRIES
): Promise<Response> {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
          "Accept-Language": "zh-HK,zh;q=0.9,en;q=0.8",
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return res;
    } catch (err) {
      if (i === attempts - 1) throw err;
      const delay = RETRY_BASE_MS * Math.pow(2, i) + Math.random() * 1000;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw new Error(`Failed to fetch ${url} after ${attempts} attempts`);
}

export abstract class BaseScraper {
  constructor(protected config: ChainConfig) {}

  abstract extractMovies(
    html: string,
    url: string
  ): Promise<RawMovie[]>;
  abstract extractShowtimes(
    html: string,
    movies: RawMovie[],
    url: string
  ): Promise<RawShowtime[]>;
  abstract extractSeatMaps(
    html: string,
    showtimes: RawShowtime[],
    url: string
  ): Promise<RawSeatMap[]>;

  async scrape(env?: Env): Promise<RawScrapeResult> {
    const result: RawScrapeResult = {
      chain_name: this.config.name,
      scraped_at: new Date().toISOString(),
      movies: [],
      showtimes: [],
      seat_maps: [],
      errors: [],
    };

    try {
      const mainUrl = `${this.config.baseUrl}${this.config.showtimesPath}`;
      console.log(`[${this.config.name}] Fetching ${mainUrl}`);

      let html: string;

      if (this.config.usesBrowserRendering) {
        html = await this.browserFetch(mainUrl, env);
      } else {
        const res = await fetchWithRetry(mainUrl);
        html = await res.text();
      }

      // Layer 1 & 2: extract structured data
      const embeddedData = this.tryExtractEmbeddedJson(html);
      if (embeddedData) {
        console.log(`[${this.config.name}] Found embedded JSON, using fast path`);
        result.movies = await this.extractMoviesFromJson(embeddedData);
        result.showtimes = await this.extractShowtimesFromJson(embeddedData);
        result.seat_maps = await this.extractSeatMapsFromJson(embeddedData);
      } else {
        console.log(`[${this.config.name}] No embedded JSON, using CSS selectors`);
        result.movies = await this.extractMovies(html, mainUrl);
        result.showtimes = await this.extractShowtimes(html, result.movies, mainUrl);
      }

      // Layer 3: LLM fallback if we got nothing
      if (result.movies.length === 0) {
        console.log(`[${this.config.name}] CSS extraction yielded nothing, trying LLM fallback`);
        result.errors.push("CSS/JSON extraction returned 0 movies");
        const llmResult = await this.llmFallback(html);
        if (llmResult) {
          result.movies = llmResult.movies;
          result.showtimes = llmResult.showtimes;
        }
      }

      console.log(
        `[${this.config.name}] Scraped ${result.movies.length} movies, ${result.showtimes.length} showtimes`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push(msg);
      console.error(`[${this.config.name}] Scrape failed: ${msg}`);
    }

    return result;
  }

  protected tryExtractEmbeddedJson(_html: string): Record<string, unknown> | null {
    return null;
  }

  protected async extractMoviesFromJson(
    _data: Record<string, unknown>
  ): Promise<RawMovie[]> {
    return [];
  }

  protected async extractShowtimesFromJson(
    _data: Record<string, unknown>
  ): Promise<RawShowtime[]> {
    return [];
  }

  protected async extractSeatMapsFromJson(
    _data: Record<string, unknown>
  ): Promise<RawSeatMap[]> {
    return [];
  }

  protected async browserFetch(url: string, env?: Env): Promise<string> {
    console.log(`[${this.config.name}] Browser rendering: ${url}`);

    // 1. Try Cloudflare Browser Rendering binding (production)
    if (env?.BROWSER) {
      try {
        const { launch } = await import("@cloudflare/puppeteer");
        const browser = await launch(env.BROWSER as never);
        const page = await browser.newPage();
        try {
          await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 });
          const html = await page.content();
          return html;
        } finally {
          await browser.close();
        }
      } catch (e) {
        console.warn(`[${this.config.name}] Cloudflare browser failed, falling back to local puppeteer:`, (e as Error).message?.substring(0, 120));
      }
    }

    // 2. Local dev fallback — real puppeteer
    try {
      const puppeteer = await import("puppeteer");
      const browser = await puppeteer.default.launch({
        headless: true as any,
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();
      try {
        await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 });
        const html = await page.content();
        return html;
      } finally {
        await browser.close();
      }
    } catch (e) {
      console.warn(`[${this.config.name}] Local puppeteer also failed:`, (e as Error).message?.substring(0, 120));
    }

    throw new Error(
      `[${this.config.name}] Browser rendering not available. ` +
      `Add [[browser]] binding to wrangler.toml and deploy.`
    );
  }

  protected async llmFallback(
    html: string
  ): Promise<{ movies: RawMovie[]; showtimes: RawShowtime[] } | null> {
    const truncated = html.slice(0, 60_000);
    const schema = {
      type: "object",
      properties: {
        movies: {
          type: "array",
          items: {
            type: "object",
            properties: {
              external_movie_id: { type: "string" },
              title_en: { type: "string" },
              title_zh: { type: "string" },
              year: { type: "integer" },
            },
            required: ["external_movie_id", "title_en"],
          },
        },
        showtimes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              external_movie_id: { type: "string" },
              external_showtime_id: { type: "string" },
              theater: { type: "string" },
              start_time: { type: "string" },
              price: { type: "number" },
            },
            required: ["external_movie_id", "external_showtime_id", "theater", "start_time"],
          },
        },
      },
    };

    try {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${(globalThis as unknown as { env?: { OPENAI_API_KEY?: string } }).env?.OPENAI_API_KEY ?? ""}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            {
              role: "system",
              content: `Extract movie and showtime data from this HTML. Respond with valid JSON matching this schema: ${JSON.stringify(schema)}. The chain is ${this.config.name}. Use the current year for missing year fields. Generate stable IDs from the data.`,
            },
            { role: "user", content: truncated },
          ],
          response_format: { type: "json_object" },
          temperature: 0,
        }),
      });
      if (!res.ok) return null;
      const json = await res.json<{
        choices: [{ message: { content: string } }];
      }>();
      const parsed = JSON.parse(json.choices[0].message.content);
      return {
        movies: parsed.movies.map((m: Record<string, unknown>) => ({
          chain_name: this.config.name,
          external_movie_id: String(m.external_movie_id),
          title_en: String(m.title_en),
          title_zh: (m.title_zh as string) ?? null,
          year: (m.year as number) ?? null,
          poster_url: null,
          synopsis: null,
          genre: null,
          duration_minutes: null,
          language: null,
        })),
        showtimes: parsed.showtimes.map((s: Record<string, unknown>) => ({
          chain_name: this.config.name,
          external_movie_id: String(s.external_movie_id),
          external_showtime_id: String(s.external_showtime_id),
          theater: String(s.theater),
          screen: null,
          start_time: String(s.start_time),
          end_time: null,
          price: (s.price as number) ?? null,
          language: null,
          subtitles: null,
          booking_url: null,
        })),
      };
    } catch {
      return null;
    }
  }

  async acquireLock(env: Env): Promise<boolean> {
    const workerId = crypto.randomUUID();
    const { success } = await env.DB.prepare(
      `INSERT INTO scraper_locks (chain_name, started_at, worker_id)
       VALUES (?, datetime('now'), ?)
       ON CONFLICT(chain_name) DO NOTHING`
    )
      .bind(this.config.name, workerId)
      .run();
    if (!success) {
      console.log(`[${this.config.name}] Lock held by another instance, skipping`);
      return false;
    }
    return true;
  }

  async releaseLock(env: Env): Promise<void> {
    await env.DB.prepare(
      `DELETE FROM scraper_locks WHERE chain_name = ?`
    )
      .bind(this.config.name)
      .run();
  }

  async saveResult(result: RawScrapeResult, env: Env): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO raw_scrapes (chain_name, scraped_at, data_json, error_log)
       VALUES (?, ?, ?, ?)`
    )
      .bind(
        result.chain_name,
        result.scraped_at,
        JSON.stringify(result),
        result.errors.length > 0 ? result.errors.join("; ") : null
      )
      .run();
  }
}
