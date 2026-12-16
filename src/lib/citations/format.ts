/**
 * In-text citations and reference-list entries in four styles. Written by
 * hand instead of pulling in a CSL engine: the output is deterministic, easy
 * to test, and identical in the editor, the reference list and the export.
 */

export type CitationStyle = "apa" | "ieee" | "chicago" | "harvard";

export const CITATION_STYLES: { id: CitationStyle; label: string }[] = [
  { id: "apa", label: "APA 7" },
  { id: "ieee", label: "IEEE" },
  { id: "chicago", label: "Chicago (author-date)" },
  { id: "harvard", label: "Harvard" },
];

export interface CiteSource {
  sid: string;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  url: string | null;
  container: string | null;
}

export interface Name {
  family: string;
  given: string;
  /** True for organisations, which are never inverted or abbreviated. */
  literal: boolean;
}

const ORGANISATION =
  /\b(badan|pusat|statistik|kementerian|dinas|pemerintah|universitas|institut|lembaga|komisi|direktorat|university|institute|organi[sz]ation|nations|committee|group|association|ministry|department|agency|bank|council|society|consortium|collaboration|team|foundation|commission|office|centre|center|network|initiative)\b/i;

/** Accepts "Luo, Wei", "Wei Luo", "Luo W" and "Hauta-Alus HH" (PubMed style). */
export function parseName(raw: string): Name {
  const name = raw.replace(/\s+/g, " ").replace(/\.$/, "").trim();
  if (ORGANISATION.test(name) || /^[A-Z0-9&.\- ]{2,}$/.test(name)) return { family: name, given: "", literal: true };
  if (name.includes(",")) {
    const [family, ...rest] = name.split(",");
    return { family: family.trim(), given: rest.join(",").trim(), literal: false };
  }
  const parts = name.split(" ");
  if (parts.length === 1) return { family: name, given: "", literal: true };
  const last = parts[parts.length - 1];
  // PubMed style: family name first, then initials without dots ("Qi F", "Hauta-Alus HH").
  if (/^[A-Z]{1,3}$/.test(last)) {
    return { family: parts.slice(0, -1).join(" "), given: last.split("").join(" "), literal: false };
  }
  if (parts.length > 4) return { family: name, given: "", literal: true };
  return { family: last, given: parts.slice(0, -1).join(" "), literal: false };
}

function initials(given: string, sep = " "): string {
  return given
    .split(/[\s]+/)
    .filter(Boolean)
    .map((p) =>
      p
        .split("-")
        .map((h) => `${h[0].toUpperCase()}.`)
        .join("-"),
    )
    .join(sep);
}

const names = (s: CiteSource): Name[] => s.authors.map(parseName).filter((n) => n.family);
const year = (s: CiteSource) => (s.year ? String(s.year) : "n.d.");
const stripDot = (t: string) => t.trim().replace(/[.\s]+$/, "");
/** The DOI when the stored value really is one; metadata sometimes holds a placeholder such as "Not stated". */
const doiOf = (s: CiteSource): string | null => s.doi?.trim().match(/^(?:https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i)?.[1] ?? null;
const link = (s: CiteSource) => {
  const doi = doiOf(s);
  return doi ? `https://doi.org/${doi}` : (s.url ?? "");
};

function shortTitle(s: CiteSource): string {
  const words = stripDot(s.title).split(" ");
  return words.length > 4 ? `${words.slice(0, 4).join(" ")}…` : words.join(" ");
}

/** "Luo & Qi", "Jumadi et al.", or a short title when there are no authors. */
function authorLabel(s: CiteSource, and: string, etAlFrom: number): string {
  const n = names(s);
  if (n.length === 0) return `"${shortTitle(s)}"`;
  if (n.length === 1) return n[0].family;
  if (n.length < etAlFrom) {
    return `${n.slice(0, -1).map((x) => x.family).join(", ")} ${and} ${n[n.length - 1].family}`;
  }
  return `${n[0].family} et al.`;
}

/**
 * In-text citation for one or more sources at the same place.
 * `numbers` maps sid to its IEEE number (order of first appearance).
 */
export function inText(style: CitationStyle, sources: CiteSource[], numbers: Map<string, number>): string {
  if (!sources.length) return "(?)";
  if (style === "ieee") {
    const ns = sources.map((s) => numbers.get(s.sid) ?? 0).sort((a, b) => a - b);
    return `[${ns.map((n) => (n ? String(n) : "?")).join(", ")}]`;
  }
  const one = (s: CiteSource) => {
    if (style === "apa") return `${authorLabel(s, "&", 3)}, ${year(s)}`;
    if (style === "chicago") return `${authorLabel(s, "and", 4)} ${year(s)}`;
    return `${authorLabel(s, "and", 4)}, ${year(s)}`;
  };
  return `(${sources.map(one).join("; ")})`;
}

function apaAuthors(n: Name[]): string {
  const fmt = (x: Name) => (x.literal || !x.given ? x.family : `${x.family}, ${initials(x.given)}`);
  if (n.length === 0) return "";
  if (n.length === 1) return fmt(n[0]);
  if (n.length <= 20) return `${n.slice(0, -1).map(fmt).join(", ")}, & ${fmt(n[n.length - 1])}`;
  return `${n.slice(0, 19).map(fmt).join(", ")}, … ${fmt(n[n.length - 1])}`;
}

function ieeeAuthors(n: Name[]): string {
  const fmt = (x: Name) => (x.literal || !x.given ? x.family : `${initials(x.given)} ${x.family}`);
  if (n.length === 0) return "";
  if (n.length > 6) return `${fmt(n[0])} et al.`;
  if (n.length === 1) return fmt(n[0]);
  if (n.length === 2) return `${fmt(n[0])} and ${fmt(n[1])}`;
  return `${n.slice(0, -1).map(fmt).join(", ")}, and ${fmt(n[n.length - 1])}`;
}

function chicagoAuthors(n: Name[]): string {
  const inverted = (x: Name) => (x.literal || !x.given ? x.family : `${x.family}, ${x.given}`);
  const natural = (x: Name) => (x.literal || !x.given ? x.family : `${x.given} ${x.family}`);
  if (n.length === 0) return "";
  if (n.length === 1) return inverted(n[0]);
  if (n.length > 10) return `${inverted(n[0])}, ${n.slice(1, 7).map(natural).join(", ")}, et al`;
  return `${inverted(n[0])}, ${n.slice(1, -1).map(natural).join(", ")}${n.length > 2 ? "," : ""} and ${natural(n[n.length - 1])}`.replace(
    ", ,",
    ",",
  );
}

function harvardAuthors(n: Name[]): string {
  const fmt = (x: Name) => (x.literal || !x.given ? x.family : `${x.family}, ${initials(x.given, "")}`);
  if (n.length === 0) return "";
  if (n.length === 1) return fmt(n[0]);
  return `${n.slice(0, -1).map(fmt).join(", ")} and ${fmt(n[n.length - 1])}`;
}

export interface Entry {
  sid: string;
  /** IEEE number, or null for author-date styles. */
  number: number | null;
  /** Plain text of the entry. */
  text: string;
  /** The part of `text` to set in italics (container or title), if any. */
  italic: string | null;
}

export function bibliographyEntry(style: CitationStyle, s: CiteSource, number: number | null): Entry {
  const n = names(s);
  const title = stripDot(s.title);
  const container = s.container ? stripDot(s.container) : "";
  const url = link(s);
  const lead = n.length ? "" : `${title}. `;
  let text: string;
  if (style === "apa") {
    text = n.length
      ? `${stripDot(apaAuthors(n))}. (${year(s)}). ${title}.${container ? ` ${container}.` : ""}${url ? ` ${url}` : ""}`
      : `${title}. (${year(s)}).${container ? ` ${container}.` : ""}${url ? ` ${url}` : ""}`;
  } else if (style === "ieee") {
    const doi = doiOf(s) ? ` doi: ${doiOf(s)}.` : url ? ` [Online]. Available: ${url}` : "";
    text = `[${number ?? "?"}] ${n.length ? `${ieeeAuthors(n)}, ` : ""}"${title}," ${container ? `${container}, ` : ""}${year(s)}.${doi}`;
  } else if (style === "chicago") {
    text = `${lead ? "" : `${stripDot(chicagoAuthors(n))}. `}${year(s)}. "${title}."${container ? ` ${container}.` : ""}${url ? ` ${url}.` : ""}`;
    if (lead) text = `"${title}." ${year(s)}.${container ? ` ${container}.` : ""}${url ? ` ${url}.` : ""}`;
  } else {
    text = `${n.length ? `${harvardAuthors(n)} ` : `${title} `}(${year(s)})${n.length ? ` '${title}'` : ""}${container ? `, ${container}` : ""}.${
      doiOf(s) ? ` doi: ${doiOf(s)}.` : url ? ` Available at: ${url}.` : ""
    }`;
  }
  return { sid: s.sid, number, text, italic: container || null };
}

function sortKey(s: CiteSource): string {
  const n = names(s);
  return `${(n[0]?.family ?? s.title).toLowerCase()} ${s.year ?? 9999} ${s.title.toLowerCase()}`;
}

/**
 * Reference list for the cited sources. `citedInOrder` is every cited sid in
 * order of first appearance; IEEE numbers follow that order, author-date
 * styles sort alphabetically.
 */
export function buildBibliography(
  style: CitationStyle,
  sources: CiteSource[],
  citedInOrder: string[],
): { entries: Entry[]; numbers: Map<string, number> } {
  const byId = new Map(sources.map((s) => [s.sid, s]));
  const unique = [...new Set(citedInOrder)].filter((sid) => byId.has(sid));
  const numbers = new Map(unique.map((sid, i) => [sid, i + 1]));
  const cited = unique.map((sid) => byId.get(sid)!);
  const ordered = style === "ieee" ? cited : [...cited].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return {
    entries: ordered.map((s) => bibliographyEntry(style, s, style === "ieee" ? (numbers.get(s.sid) ?? null) : null)),
    numbers,
  };
}
