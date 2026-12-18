/**
 * Scite Smart Citation tallies: how often later papers support, contradict or
 * merely mention a work. The tallies endpoint is public, so this works
 * without a key; a Scite key (the author's, or the server's SCITE_API_KEY) is
 * sent along when there is one.
 */

export interface Tally {
  supporting: number;
  contradicting: number;
  mentioning: number;
  citingPublications: number | null;
}

/** Tallies by lower-cased DOI. Empty when Scite cannot be reached: tallies only inform, they never block a search. */
export async function sciteTallies(dois: string[], ownKey?: string): Promise<Map<string, Tally>> {
  const out = new Map<string, Tally>();
  const wanted = [...new Set(dois.filter(Boolean))];
  if (!wanted.length) return out;
  const key = ownKey?.trim() || process.env.SCITE_API_KEY?.trim();
  try {
    const res = await fetch("https://api.scite.ai/tallies", {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(wanted),
    });
    if (!res.ok) return out;
    const json = (await res.json()) as { tallies?: Record<string, Tally> };
    for (const [doi, tally] of Object.entries(json.tallies ?? {})) out.set(doi.toLowerCase(), tally);
  } catch {
    // unreachable or slow: the search goes on without tallies
  }
  return out;
}

/**
 * What a paid Scite API plan adds (the `api_partner` endpoints, counted against the plan's calls):
 * search over citation statements, and papers related to a given one.
 */

/** A sentence in which a later paper cites a work, as Scite classified it. */
export interface CitationStatement {
  type: string;
  snippet: string;
  section: string | null;
}

export interface ScitePaper {
  doi: string;
  title: string;
  authors: string[];
  year: number | null;
  journal: string | null;
  openAccess: boolean;
  tally: Tally | null;
  /** Editorial notices on the work: "retracted", "has correction", "expression of concern"… */
  notices: string[];
  statements: CitationStatement[];
}

const clean = (value: unknown) => String(value ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

function toPaper(raw: unknown): ScitePaper | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const doi = clean(r.doi);
  if (!doi) return null;
  const authors = (Array.isArray(r.authors) ? r.authors : []).map((a) => {
    const one = (a ?? {}) as { family?: unknown; given?: unknown; authorName?: unknown };
    return clean(one.family ? `${clean(one.family)}${one.given ? `, ${clean(one.given)}` : ""}` : one.authorName);
  });
  const notices = (Array.isArray(r.editorialNotices) ? r.editorialNotices : []).map((n) => clean((n as { status?: unknown })?.status));
  const statements = (Array.isArray(r.citations) ? r.citations : []).map((c) => {
    const one = (c ?? {}) as { type?: unknown; snippet?: unknown; section?: unknown };
    return { type: clean(one.type) || "mentioning", snippet: clean(one.snippet), section: clean(one.section) || null };
  });
  return {
    doi,
    title: clean(r.title) || doi,
    authors: authors.filter(Boolean),
    year: Number(r.year) || null,
    journal: clean(r.journal) || null,
    openAccess: r.isOa === true,
    tally: (r.tally as Tally | null) ?? null,
    notices: [...new Set(notices.filter(Boolean))],
    statements: statements.filter((s) => s.snippet),
  };
}

/** The key the paid endpoints are called with: the author's, or the server's. */
export const sciteKey = (ownKey?: string) => ownKey?.trim() || process.env.SCITE_API_KEY?.trim() || "";

async function partner(path: string, key: string): Promise<unknown> {
  const res = await fetch(`https://api.scite.ai/api_partner${path}`, {
    signal: AbortSignal.timeout(40_000),
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error("Scite refused the key for this request: it is invalid or expired, or the plan does not include the paid API. Check it at scite.ai, or switch Scite to Free in the key dialog.");
  }
  if (res.status === 429) throw new Error("Scite's limit of API calls is reached for now.");
  if (!res.ok) throw new Error(`Scite answered with HTTP ${res.status}.`);
  return res.json();
}

/**
 * Search the sentences in which papers cite other papers. Each hit is a paper with the statements
 * that match, so a claim can be looked up as the literature states, supports or disputes it.
 */
export async function sciteStatements(term: string, key: string, stance: "any" | "supporting" | "contrasting" = "any", limit = 10): Promise<{ total: number; papers: ScitePaper[] }> {
  const query = new URLSearchParams({ term, mode: "citations", limit: String(limit) });
  if (stance !== "any") query.append("citation_types", stance);
  const json = (await partner(`/search?${query}`, key)) as { count?: number; hits?: unknown[] };
  const papers = (json.hits ?? []).map(toPaper).filter((p): p is ScitePaper => p !== null);
  return { total: Number(json.count) || papers.length, papers };
}

/** Papers Scite recommends reading next to the one with this DOI. */
export async function sciteRelated(doi: string, key: string): Promise<ScitePaper[]> {
  const json = await partner(`/recommend-papers/${encodeURIComponent(doi).replace(/%2F/gi, "/")}`, key);
  return (Array.isArray(json) ? json : []).map(toPaper).filter((p): p is ScitePaper => p !== null);
}
