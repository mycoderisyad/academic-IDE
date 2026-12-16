/**
 * Convert JATS full-text XML (the format Europe PMC serves) to plain text.
 * Keeps title, abstract, section headings, paragraphs, lists and table cells.
 * Drops the reference list, figures' binary parts, formulas markup and
 * back matter, which add tokens without adding checkable claims.
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[code] ?? match;
  });
}

function dropElements(xml: string, names: string[]): string {
  let out = xml;
  for (const name of names) {
    out = out.replace(new RegExp(`<${name}\\b[^>]*/>`, "g"), "");
    // Non-greedy, repeated until stable to handle nesting of the same element.
    const re = new RegExp(`<${name}\\b[^>]*>(?:(?!<${name}\\b)[\\s\\S])*?</${name}>`, "g");
    let previous: string;
    do {
      previous = out;
      out = out.replace(re, "");
    } while (out !== previous);
  }
  return out;
}

function firstElement(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? m[1] : null;
}

function inline(xml: string): string {
  return decodeEntities(xml.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function blocks(xml: string): string {
  let out = dropElements(xml, [
    "ref-list",
    "fn-group",
    "ack",
    "glossary",
    "app-group",
    "supplementary-material",
    "graphic",
    "inline-graphic",
    "media",
    "inline-formula",
    "disp-formula",
    "tex-math",
    "object-id",
    "table-wrap-foot",
  ]);
  out = out
    .replace(/<xref\b[^>]*ref-type="bibr"[^>]*>[\s\S]*?<\/xref>/g, "")
    .replace(/<title\b[^>]*>([\s\S]*?)<\/title>/g, (_, t: string) => `\n\n## ${inline(t)}\n\n`)
    .replace(/<label\b[^>]*>([\s\S]*?)<\/label>/g, (_, t: string) => `${inline(t)} `)
    .replace(/<\/(p|caption|list-item|tr|sec|abstract)>/g, "\n\n")
    .replace(/<\/(td|th)>/g, " | ")
    .replace(/<list-item\b[^>]*>/g, "- ")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(out)
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ +([.,;:)])/g, "$1")
    .replace(/\(\s*[,;\s]*\)/g, "")
    .replace(/\[\s*[,;\s–-]*\]/g, "")
    .trim();
}

export interface JatsText {
  title: string | null;
  text: string;
  license: string | null;
}

export function jatsToText(xml: string): JatsText {
  const front = firstElement(xml, "front") ?? "";
  const titleXml = firstElement(front, "article-title");
  const title = titleXml ? inline(titleXml) : null;

  const licenseHref = xml.match(/<license\b[^>]*xlink:href="([^"]+)"/)?.[1] ?? null;
  const licenseUri = xml.match(/<ali:license_ref\b[^>]*>([^<]+)</)?.[1]?.trim() ?? null;

  const abstracts = [...front.matchAll(/<abstract\b[^>]*>([\s\S]*?)<\/abstract>/g)].map((m) => blocks(m[1]));
  const bodyXml = firstElement(xml, "body");
  const parts: string[] = [];
  if (title) parts.push(`# ${title}`);
  if (abstracts.length) parts.push(`## Abstract\n\n${abstracts[0]}`);
  if (bodyXml) parts.push(blocks(bodyXml));
  return {
    title,
    text: parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim(),
    license: licenseHref ?? licenseUri,
  };
}
