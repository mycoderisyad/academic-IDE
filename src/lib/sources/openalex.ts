import type { NewSource } from "../db";
import { readLink } from "./ingest";
import type { SearchPage, SourceCandidate, SourceProvider } from "./types";

/**
 * OpenAlex: a catalogue of scholarly works in every field. Only open-access
 * works are returned, because a source is useful here only when its full text
 * can be put in front of the model. OpenAlex holds the metadata and the link;
 * the text itself is read from the publisher or repository the link points to.
 *
 * Works without a key on a small daily budget shared per IP address; a free
 * key in OPENALEX_API_KEY raises it (https://openalex.org/settings/api).
 */

const BASE = "https://api.openalex.org";
const FIELDS = "id,title,publication_year,doi,open_access,best_oa_location,primary_location,authorships,abstract_inverted_index";

interface OaLocation {
  landing_page_url?: string | null;
  pdf_url?: string | null;
  license?: string | null;
  source?: { display_name?: string | null } | null;
}

interface OaWork {
  id?: string;
  title?: string | null;
  publication_year?: number | null;
  doi?: string | null;
  open_access?: { is_oa?: boolean; oa_url?: string | null } | null;
  best_oa_location?: OaLocation | null;
  primary_location?: OaLocation | null;
  authorships?: { author?: { display_name?: string | null } | null }[];
  abstract_inverted_index?: Record<string, number[]> | null;
}

/** OpenAlex stores abstracts as word -> positions; put the words back in order. */
function abstractOf(index: OaWork["abstract_inverted_index"]): string | null {
  if (!index) return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) for (const at of positions) words[at] = word;
  return words.join(" ").replace(/\s+/g, " ").trim() || null;
}

/** "Colin Andrew Stedmon" -> "Stedmon, Colin Andrew", the form the reference list expects. */
function familyFirst(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts.length < 2 || name.includes(",") ? name.trim() : `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(" ")}`;
}

function toCandidate(w: OaWork): SourceCandidate | null {
  const ref = w.id?.split("/").pop();
  if (!ref || !w.title) return null;
  const best = w.best_oa_location;
  return {
    provider: "openalex",
    ref,
    title: w.title,
    authors: (w.authorships ?? []).map((a) => familyFirst(a.author?.display_name ?? "")).filter(Boolean),
    year: w.publication_year ?? null,
    doi: w.doi?.replace(/^https?:\/\/doi\.org\//i, "") ?? null,
    url: best?.pdf_url ?? w.open_access?.oa_url ?? best?.landing_page_url ?? null,
    license: best?.license ?? null,
    container: w.primary_location?.source?.display_name ?? best?.source?.display_name ?? null,
    abstract: abstractOf(w.abstract_inverted_index),
  };
}

async function get<T>(path: string, params: Record<string, string>): Promise<T | null> {
  const key = process.env.OPENALEX_API_KEY?.trim();
  const query = new URLSearchParams({ ...params, select: FIELDS, ...(key ? { api_key: key } : {}) });
  const res = await fetch(`${BASE}${path}?${query}`, {
    signal: AbortSignal.timeout(30_000),
    headers: { "User-Agent": "academic-ide/0.1" },
  });
  if (res.status === 404) return null;
  if (res.status === 429) throw new Error("OpenAlex's free daily search budget is used up. Set OPENALEX_API_KEY (free) or try again tomorrow.");
  if (!res.ok) throw new Error(`OpenAlex answered with HTTP ${res.status}.`);
  return (await res.json()) as T;
}

/** Links that may hold the full text of a work, the most direct first. */
function fullTextLinks(w: OaWork): string[] {
  const links = [w.best_oa_location?.pdf_url, w.open_access?.oa_url, w.best_oa_location?.landing_page_url, w.doi];
  return [...new Set(links.filter((l): l is string => Boolean(l)))];
}

/** Shorter than this is a landing page or an abstract, not the work. */
const MIN_FULL_TEXT = 3000;

export const openAlex: Omit<SourceProvider, "fetch"> & {
  /** Full text of a work; `firecrawl` is an optional key for links that refuse a plain download. */
  fetch(candidate: SourceCandidate, firecrawl?: string): Promise<NewSource | null>;
  /** Look one work up by its OpenAlex id (W4389569454) or its DOI. */
  lookup(ref: string): Promise<SourceCandidate | null>;
} = {
  id: "openalex",
  label: "OpenAlex (open access, all fields)",
  available: () => true,

  async search(query, options = {}): Promise<SearchPage> {
    const json = await get<{ meta?: { count?: number }; results?: OaWork[] }>("/works", {
      search: query,
      filter: "open_access.is_oa:true",
      "per-page": String(Math.min(options.pageSize ?? 8, 25)),
    });
    const candidates = (json?.results ?? []).map(toCandidate).filter((c): c is SourceCandidate => c !== null);
    return { total: json?.meta?.count ?? candidates.length, candidates, next: null };
  },

  async lookup(ref) {
    const doi = ref.match(/\b10\.\d{4,9}\/\S+/)?.[0];
    const id = ref.match(/\bW\d+\b/i)?.[0];
    if (!doi && !id) return null;
    const work = await get<OaWork>(`/works/${doi ? `doi:${doi}` : id!.toUpperCase()}`, {});
    return work ? toCandidate(work) : null;
  },

  async fetch(candidate, firecrawl): Promise<NewSource | null> {
    const work = await get<OaWork>(`/works/${candidate.ref}`, {});
    const links = work ? fullTextLinks(work) : candidate.url ? [candidate.url] : [];
    for (const link of links) {
      // A publisher that refuses the request or serves a page without the article is skipped; the next link may work.
      const extracted = await readLink(link, firecrawl, MIN_FULL_TEXT).catch(() => null);
      if (!extracted || extracted.text.length < MIN_FULL_TEXT) continue;
      return {
        kind: "provider",
        title: candidate.title,
        authors: candidate.authors,
        year: candidate.year,
        doi: candidate.doi,
        url: extracted.url ?? link,
        license: candidate.license,
        container: candidate.container,
        text: extracted.text,
      };
    }
    return null;
  },
};
