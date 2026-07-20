import type { Env } from "../shared/types";

interface TmdbSearchResult {
  id: number;
  title: string;
  original_title: string;
  release_date: string;
  poster_path: string | null;
  overview: string;
  genre_ids: number[];
}

interface TmdbGenre {
  id: number;
  name: string;
}

const TMDB_BASE = "https://api.themoviedb.org/3";
const KV_TTL = 86400; // 24 hours

let genreMap: Map<number, string> | null = null;

async function getGenres(apiKey: string): Promise<Map<number, string>> {
  if (genreMap) return genreMap;

  const res = await fetch(
    `${TMDB_BASE}/genre/movie/list?language=en`,
    {
      headers: { Authorization: `Bearer ${apiKey}` },
    }
  );

  if (!res.ok) {
    genreMap = new Map();
    return genreMap;
  }

  const data = await res.json<{ genres: TmdbGenre[] }>();
  genreMap = new Map(data.genres.map((g) => [g.id, g.name]));
  return genreMap;
}

export interface TmdbEnrichment {
  tmdb_id: number;
  title_en: string;
  title_zh: string | null;
  year: number | null;
  poster_url: string | null;
  synopsis: string | null;
  genre: string | null; // JSON array
}

export async function searchMovie(
  title: string,
  year: number | null,
  env: Env
): Promise<TmdbEnrichment | null> {
  if (!env.TMDB_API_KEY) return null;

  const cacheKey = `tmdb:search:${title}:${year ?? "any"}`;

  // Try KV
  try {
    const cached = await env.CACHE_KV.get(cacheKey, "json");
    if (cached) return cached as TmdbEnrichment;
  } catch {
    // KV might not be available in dev
  }

  const params = new URLSearchParams({
    query: title,
    language: "zh-HK",
  });
  if (year) params.set("year", String(year));

  try {
    const res = await fetch(
      `${TMDB_BASE}/search/movie?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${env.TMDB_API_KEY}` },
      }
    );

    if (!res.ok) return null;

    const data = await res.json<{ results: TmdbSearchResult[] }>();
    if (data.results.length === 0) return null;

    const m = data.results[0];
    const genres = await getGenres(env.TMDB_API_KEY);

    const enrichment: TmdbEnrichment = {
      tmdb_id: m.id,
      title_en: m.title,
      title_zh: m.original_title !== m.title ? m.original_title : null,
      year: m.release_date ? parseInt(m.release_date.slice(0, 4), 10) : null,
      poster_url: m.poster_path
        ? `https://image.tmdb.org/t/p/w500${m.poster_path}`
        : null,
      synopsis: m.overview || null,
      genre: m.genre_ids.length > 0
        ? JSON.stringify(m.genre_ids.map((id) => genres.get(id) ?? "").filter(Boolean))
        : null,
    };

    // Cache in KV
    try {
      await env.CACHE_KV.put(cacheKey, JSON.stringify(enrichment), {
        expirationTtl: KV_TTL,
      });
    } catch {
      // KV might not be available
    }

    return enrichment;
  } catch {
    return null;
  }
}

export async function searchMovieZh(
  titleZh: string,
  env: Env
): Promise<TmdbEnrichment | null> {
  if (!env.TMDB_API_KEY) return null;
  return searchMovie(titleZh, null, env);
}
