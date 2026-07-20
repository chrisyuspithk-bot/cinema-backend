export function normaliseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[''′`´]/g, "'")
    .replace(/[–—―-]/g, "-")
    .replace(/[""„‟]/g, '"')
    .replace(/[︰:：]/g, ":")
    .replace(/[．。．・]/g, ".")
    .replace(/[！!]/g, "!")
    .replace(/[？?]/g, "?")
    .replace(/[～~]/g, "~")
    .replace(/[＆&]/g, "&")
    .replace(/[／/]/g, "/")
    .replace(/[［\[］\]（）\(\)]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokeniseTitle(title: string): string[] {
  return normaliseTitle(title)
    .replace(/[^a-z0-9\u4e00-\u9fff\s]/g, "")
    .split(/\s+/)
    .filter(Boolean);
}

export function extractYear(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.match(/\b(19|20)\d{2}\b/);
  return m ? parseInt(m[0], 10) : null;
}

export const CHAIN_NAMES = [
  "broadway",
  "mcl",
  "emperor",
  "cinemacity",
] as const;

export type ChainName = (typeof CHAIN_NAMES)[number];

export interface ChainConfig {
  name: ChainName;
  baseUrl: string;
  showtimesPath: string;
  usesBrowserRendering: boolean;
  selectors: {
    movieList: string;
    movieTitle: string;
    movieTitleZh: string | null;
    moviePoster: string | null;
    movieYear: string | null;
    movieLink: string;
    showtimeContainer: string;
    showtimeDate: string | null;
    showtimeTime: string | null;
    showtimeTheater: string | null;
    showtimePrice: string | null;
    showtimeLanguage: string | null;
    seatContainer: string | null;
  };
}
