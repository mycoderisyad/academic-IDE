import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { normalizeText } from "../ledger/serialize";
import { complete } from "../savant/client";
import { firecrawlKey, firecrawlScrape } from "./firecrawl";

/**
 * Turn a file or a link into plain text plus bibliographic metadata.
 * Parsing libraries only collect text; the metadata is read by Savant from
 * the first pages, so the user does not have to type it.
 */

export interface Extracted {
  text: string;
  titleHint: string | null;
  url: string | null;
}

export async function extractFile(name: string, bytes: Uint8Array): Promise<Extracted> {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const titleHint = name.replace(/\.[^.]+$/, "");
  if (ext === "pdf") {
    const pdf = await getDocumentProxy(bytes);
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = (text as string[]).map((p) => p.trim()).filter(Boolean);
    if (!pages.length) throw new Error("This PDF has no text layer (it may be a scan).");
    return { text: normalizeText(pages.join("\n\n")), titleHint, url: null };
  }
  if (ext === "docx") {
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return { text: normalizeText(value), titleHint, url: null };
  }
  if (["txt", "md", "markdown"].includes(ext)) {
    return { text: normalizeText(new TextDecoder("utf-8").decode(bytes)), titleHint, url: null };
  }
  throw new Error(`Unsupported file type .${ext}. Use PDF, DOCX, TXT or MD.`);
}

export function assertPublicUrl(raw: string): URL {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http and https links are supported.");
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    host === "[::1]"
  ) {
    throw new Error("Links to private or local addresses are not allowed.");
  }
  return url;
}

export async function extractLink(raw: string): Promise<Extracted> {
  const url = assertPublicUrl(raw.trim());
  const res = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(45_000),
    headers: { "User-Agent": "academic-ide/0.1", Accept: "text/html,application/pdf;q=0.9,*/*;q=0.5" },
  });
  if (!res.ok) throw new Error(`The link answered with HTTP ${res.status}.`);
  const type = res.headers.get("content-type") ?? "";
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (type.includes("pdf") || url.pathname.toLowerCase().endsWith(".pdf")) {
    return { ...(await extractFile("link.pdf", bytes)), titleHint: null, url: url.href };
  }
  const html = new TextDecoder("utf-8").decode(bytes);
  const { document } = parseHTML(html);
  const article = new Readability(document as unknown as Document).parse();
  const text = normalizeText(article?.textContent ?? "");
  if (text.length < 200) throw new Error("Could not find readable article text at this link.");
  return { text, titleHint: article?.title ?? null, url: url.href };
}

/**
 * Read a link directly; when the site refuses or serves a page without the
 * text and a Firecrawl key is at hand, read it through Firecrawl instead.
 * `minChars` is what counts as the text being there.
 */
export async function readLink(raw: string, firecrawl?: string, minChars = 200): Promise<Extracted> {
  const key = firecrawlKey(firecrawl);
  try {
    const direct = await extractLink(raw);
    if (direct.text.length >= minChars || !key) return direct;
  } catch (error) {
    if (!key) throw error;
  }
  return firecrawlScrape(assertPublicUrl(raw.trim()).href, key);
}

const DOI = /\b10\.\d{4,9}\/[^\s"<>]+/;

export interface Metadata {
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  container: string | null;
}

const metadataSchema = {
  name: "source_metadata",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["title", "authors", "year", "doi", "container"],
    properties: {
      title: { type: "string", description: "Full title of the work." },
      authors: {
        type: "array",
        items: { type: "string" },
        description: 'Authors in order, each as "Family, Given" (e.g. "Luo, Wei"). Organisation names as written.',
      },
      year: { type: "integer", description: "Publication year, or 0 if not stated." },
      doi: { type: "string", description: "DOI without the https://doi.org/ prefix, or an empty string." },
      container: {
        type: "string",
        description:
          "Name only of the journal, book, conference, publisher or website it appeared in (no place, date or identifiers), or an empty string.",
      },
    },
  },
} as const;

/**
 * A DOI counts as the document's own only when it is printed at the top of a
 * file or is part of a web page's address. Anywhere else it belongs to a work
 * the document cites (an encyclopedia page lists hundreds).
 */
function ownDoi(doi: string | undefined, extracted: Extracted): string | null {
  if (!doi) return null;
  const where = (extracted.url ?? extracted.text.slice(0, 2500)).toLowerCase();
  return where.includes(doi.toLowerCase()) ? doi : null;
}

/** Read title, authors, year, DOI and venue from the start of a document. */
export async function extractMetadata(extracted: Extracted, apiKey?: string): Promise<Metadata> {
  const fallback: Metadata = {
    title: extracted.titleHint || "Untitled source",
    authors: [],
    year: null,
    // Only a DOI printed at the top of a file is the document's own; further down it is a reference.
    doi: extracted.url ? null : (extracted.text.slice(0, 2500).match(DOI)?.[0]?.replace(/[.,;)]+$/, "") ?? null),
    container: null,
  };
  try {
    const head = extracted.text.slice(0, 7000);
    const result = await complete({
      messages: [
        {
          role: "system",
          content:
            "Extract bibliographic metadata from the beginning of a document. Use only what the text states. Never guess authors or years. If the document states no title, return the given file name or page title as the title, with nothing added.",
        },
        {
          role: "user",
          content: `File name or page title: ${extracted.titleHint ?? "(none)"}\nURL: ${extracted.url ?? "(none)"}\n\n<document_start>\n${head}\n</document_start>`,
        },
      ],
      estimatedInputTokens: Math.ceil(head.length / 3.5) + 300,
      cacheKey: "metadata",
      effort: "low",
      maxTokens: 16_000,
      jsonSchema: metadataSchema,
      metadata: { agent: "metadata" },
      apiKey,
    });
    const m = JSON.parse(result.content) as {
      title: string;
      authors: string[];
      year: number;
      doi: string;
      container: string;
    };
    return {
      title: m.title?.trim() && !/not stated|unknown|untitled/i.test(m.title) ? m.title.trim() : fallback.title,
      authors: (m.authors ?? []).map((a) => a.trim()).filter(Boolean),
      year: m.year && m.year > 1400 ? m.year : null,
      doi: ownDoi(m.doi?.trim().match(DOI)?.[0], extracted) ?? fallback.doi,
      container: m.container?.trim() || null,
    };
  } catch {
    return fallback;
  }
}
