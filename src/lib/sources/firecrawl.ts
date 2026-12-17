import { normalizeText } from "../ledger/serialize";
import type { Extracted } from "./ingest";

/**
 * Firecrawl reads pages that refuse a plain download: publisher sites behind
 * bot checks, pages built by scripts, PDFs served through a viewer. It is
 * optional and only used as a second attempt, with the author's key or the
 * server's FIRECRAWL_API_KEY.
 */

const SCRAPE = "https://api.firecrawl.dev/v2/scrape";

export function firecrawlKey(own?: string): string | undefined {
  return own?.trim() || process.env.FIRECRAWL_API_KEY?.trim() || undefined;
}

/** The page or PDF behind a link as text. Throws with a readable message when Firecrawl cannot read it either. */
export async function firecrawlScrape(url: string, key: string): Promise<Extracted> {
  const res = await fetch(SCRAPE, {
    method: "POST",
    signal: AbortSignal.timeout(120_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ url, formats: ["markdown"] }),
  });
  if (res.status === 401) throw new Error("Firecrawl rejected the API key. Check it with the key button in the agent panel.");
  if (res.status === 402) throw new Error("The Firecrawl account has no credits left.");
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    error?: string;
    data?: { markdown?: string; metadata?: { title?: string; sourceURL?: string } };
  } | null;
  if (!res.ok || !json?.success) throw new Error(json?.error ?? `Firecrawl answered with HTTP ${res.status}.`);
  const text = normalizeText(json.data?.markdown ?? "");
  if (text.length < 200) throw new Error("Firecrawl found no readable text at this link.");
  return { text, titleHint: json.data?.metadata?.title ?? null, url: json.data?.metadata?.sourceURL ?? url };
}

export interface WebResult {
  url: string;
  title: string;
  description: string;
}

/** Web search: pages of institutions, reports and articles that a catalogue of papers does not hold. */
export async function firecrawlSearch(query: string, key: string, limit = 8): Promise<WebResult[]> {
  const res = await fetch("https://api.firecrawl.dev/v2/search", {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, limit }),
  });
  if (res.status === 401) throw new Error("Firecrawl rejected the API key. Check it with the key button in the agent panel.");
  if (res.status === 402) throw new Error("The Firecrawl account has no credits left.");
  const json = (await res.json().catch(() => null)) as { success?: boolean; error?: string; data?: { web?: Partial<WebResult>[] } } | null;
  if (!res.ok || !json?.success) throw new Error(json?.error ?? `Firecrawl answered with HTTP ${res.status}.`);
  return (json.data?.web ?? [])
    .filter((r): r is WebResult => Boolean(r.url))
    .map((r) => ({ url: r.url, title: r.title ?? r.url, description: r.description ?? "" }));
}
