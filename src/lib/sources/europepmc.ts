import { get as httpsGet } from "node:https";
import type { NewSource } from "../db";
import { jatsToText } from "./jats";
import type { SearchPage, SourceCandidate, SourceProvider } from "./types";

/**
 * Europe PMC REST API. No key required. Only open-access articles with a
 * CC BY licence and full text in Europe PMC are returned, so everything this
 * provider adds to a project may be redistributed with attribution.
 */

const BASE = "https://www.ebi.ac.uk/europepmc/webservices/rest";
const FILTER = 'OPEN_ACCESS:y AND LICENSE:"cc by" AND HAS_FT:y AND SRC:MED';

interface EpmcResult {
  id?: string;
  pmcid?: string;
  doi?: string;
  title?: string;
  authorString?: string;
  authorList?: { author?: { fullName?: string }[] };
  pubYear?: string;
  license?: string;
  abstractText?: string;
  journalInfo?: { journal?: { title?: string } };
  journalTitle?: string;
}

interface EpmcSearchResponse {
  hitCount?: number;
  nextCursorMark?: string;
  resultList?: { result?: EpmcResult[] };
}

interface HttpResult {
  status: number;
  ok: boolean;
  body: string;
}

/**
 * Plain node:https with a fresh connection per request. Node's built-in fetch
 * crashed the process with an internal undici assertion when Europe PMC closed
 * a connection mid-response; this path turns that into a normal retry.
 */
function httpGet(url: string, timeoutMs = 120_000): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, { agent: false, headers: { "User-Agent": "academic-ide/0.1", Connection: "close" } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("Europe PMC closed the connection early")));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        resolve({ status, ok: status >= 200 && status < 300, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Europe PMC request timed out")));
    req.on("error", reject);
  });
}

async function getWithRetry(url: string, attempts = 7): Promise<HttpResult> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await httpGet(url);
      if (res.ok || res.status === 404) return res;
      lastError = new Error(`Europe PMC HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1500 * 2 ** i)));
  }
  throw lastError;
}

function toCandidate(r: EpmcResult): SourceCandidate | null {
  if (!r.pmcid || !r.title) return null;
  const authors =
    r.authorList?.author?.map((a) => a.fullName ?? "").filter(Boolean) ??
    (r.authorString ?? "")
      .replace(/\.$/, "")
      .split(", ")
      .filter(Boolean);
  return {
    provider: "europepmc",
    ref: r.pmcid,
    title: r.title.replace(/\.$/, ""),
    authors,
    year: r.pubYear ? Number(r.pubYear) : null,
    doi: r.doi ?? null,
    url: `https://europepmc.org/article/PMC/${r.pmcid}`,
    // The search filter only admits CC BY articles; "lite" results omit the field.
    license: r.license ?? "cc by",
    container: r.journalInfo?.journal?.title ?? r.journalTitle ?? null,
    abstract: r.abstractText ?? null,
  };
}

export const europePmc: SourceProvider = {
  id: "europepmc",
  label: "Europe PMC (open access, CC BY)",
  available: () => true,

  async search(query, options = {}): Promise<SearchPage> {
    const params = new URLSearchParams({
      query: `(${query}) AND ${FILTER}`,
      format: "json",
      // "lite" responses are ~8x smaller than "core" and far less likely to time out.
      resultType: "lite",
      pageSize: String(Math.min(options.pageSize ?? 25, 100)),
      cursorMark: options.cursor ?? "*",
    });
    const res = await getWithRetry(`${BASE}/search?${params}`);
    if (!res.ok) throw new Error(`Europe PMC search failed: HTTP ${res.status}`);
    const json = JSON.parse(res.body) as EpmcSearchResponse;
    const results = json.resultList?.result ?? [];
    const candidates = results.map(toCandidate).filter((c): c is SourceCandidate => c !== null);
    const next = json.nextCursorMark && results.length > 0 ? json.nextCursorMark : null;
    return { total: json.hitCount ?? candidates.length, candidates, next };
  },

  async fetch(candidate): Promise<NewSource | null> {
    const res = await getWithRetry(`${BASE}/${encodeURIComponent(candidate.ref)}/fullTextXML`);
    if (!res.ok) return null;
    const { text, license } = jatsToText(res.body);
    if (!text) return null;
    return {
      kind: "provider",
      title: candidate.title,
      authors: candidate.authors,
      year: candidate.year,
      doi: candidate.doi,
      url: candidate.url,
      license: candidate.license ?? license,
      container: candidate.container,
      text,
    };
  },
};
