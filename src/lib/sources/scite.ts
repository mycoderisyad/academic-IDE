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
