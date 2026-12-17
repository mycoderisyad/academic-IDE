/**
 * Helpers for the editor's JSON document, shared by the browser and the
 * server. A citation is an inline node that carries the source id and the
 * verbatim passage it relies on; in plain text it becomes `[[cite:s0012]]`,
 * which is what the model sees in the ledger.
 */

import type { FigureSpec } from "./figure";

export interface Mark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface Node {
  type: string;
  attrs?: Record<string, unknown>;
  content?: Node[];
  text?: string;
  marks?: Mark[];
}

export interface CitationAttrs {
  sid: string;
  quote: string;
  start: number;
  end: number;
}

export const EMPTY_DOC: Node = { type: "doc", content: [{ type: "paragraph" }] };

export function walk(node: Node | null | undefined, visit: (n: Node) => void): void {
  if (!node) return;
  visit(node);
  for (const child of node.content ?? []) walk(child, visit);
}

/** Source ids cited in a document, in reading order (with repeats). */
export function citedSids(doc: Node | null | undefined): string[] {
  const out: string[] = [];
  walk(doc, (n) => {
    if (n.type === "citation" && typeof n.attrs?.sid === "string") out.push(n.attrs.sid);
  });
  return out;
}

export const text = (value: string, marks?: Mark[]): Node => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
export const paragraph = (...content: Node[]): Node => ({ type: "paragraph", ...(content.length ? { content } : {}) });
export const heading = (level: 1 | 2 | 3, value: string): Node => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
export const citation = (attrs: CitationAttrs): Node => ({ type: "citation", attrs: { ...attrs } });

function inlineText(node: Node): string {
  if (node.type === "text") {
    const value = node.text ?? "";
    // Keep exponents and indices readable for the model: x^(2), H_(2)O.
    if (node.marks?.some((m) => m.type === "superscript")) return `^(${value})`;
    if (node.marks?.some((m) => m.type === "subscript")) return `_(${value})`;
    return value;
  }
  if (node.type === "inlineMath") return "$" + String(node.attrs?.latex ?? "") + "$";
  if (node.type === "citation") return `[[cite:${String(node.attrs?.sid ?? "")}]]`;
  if (node.type === "hardBreak") return "\n";
  return (node.content ?? []).map(inlineText).join("");
}

/** Plain text of a document, the same on server and client. */
export function docToText(doc: Node | null | undefined): string {
  const blocks: string[] = [];
  const visit = (node: Node, prefix = "") => {
    switch (node.type) {
      case "heading":
        blocks.push(`${"#".repeat(Number(node.attrs?.level ?? 1))} ${inlineText(node)}`);
        break;
      case "paragraph": {
        const t = inlineText(node).trim();
        if (t) blocks.push(prefix + t);
        break;
      }
      case "blockMath":
        blocks.push("$$" + String(node.attrs?.latex ?? "") + "$$");
        break;
      case "image":
        // The model cannot see the picture; it reads what the picture shows.
        blocks.push(String(node.attrs?.alt ?? "").trim() || "[Figure]");
        break;
      case "bulletList":
      case "orderedList":
        (node.content ?? []).forEach((item, i) =>
          (item.content ?? []).forEach((child) => visit(child, node.type === "orderedList" ? `${i + 1}. ` : "- ")),
        );
        break;
      case "table":
        for (const row of node.content ?? []) {
          blocks.push((row.content ?? []).map((cell) => inlineText(cell).trim()).join(" | "));
        }
        break;
      default:
        for (const child of node.content ?? []) visit(child, prefix);
    }
  };
  if (doc) visit(doc);
  return blocks.join("\n\n");
}

/** Split "energy is $E = mc^2$ here" into text and formula nodes. */
export function withMath(value: string): Node[] {
  return value
    .split(/(\$[^$\n]+\$)/g)
    .filter(Boolean)
    .map((part) =>
      /^\$[^$\n]+\$$/.test(part) ? { type: "inlineMath", attrs: { latex: part.slice(1, -1).trim() } } : text(part),
    );
}

/** One sentence of generated prose with the passages that support it. */
export interface DraftSentence {
  text: string;
  citations: CitationAttrs[];
}

export interface DraftBlock {
  type: "heading" | "paragraph" | "table" | "figure";
  level: 1 | 2 | 3;
  /** The text of the block; for a table or a figure, its caption. */
  sentences: DraftSentence[];
  /** type "table": one header row and the rows below it, all of the same width. */
  table?: { header: string[]; rows: string[][] };
  /** type "figure": what to draw. */
  figure?: FigureSpec;
}

const headingKey = (node: Node): string | null =>
  node.type === "heading" ? inlineText(node).toLowerCase().replace(/\s+/g, " ").trim() : null;

const isEmptyParagraph = (node: Node): boolean => node.type === "paragraph" && !inlineText(node).trim();

/**
 * A paragraph of a template that only opens a run-in paragraph: "Abstract—",
 * "Index Terms—", "Keywords:". Returns the label without its punctuation.
 */
function leadIn(node: Node): string | null {
  if (node.type !== "paragraph") return null;
  const m = inlineText(node).trim().match(/^(\p{L}[\p{L} ]{2,30}?)\s*(?:—|:)$/u);
  return m ? m[1].toLowerCase() : null;
}

/** The label of a lead-in as the template writes it, set as the format has it: "Abstract—" bold italic, "Keywords:" italic. */
function leadInRun(placeholder: Node): Node {
  const value = inlineText(placeholder).trim();
  return value.endsWith(":") ? text(`${value} `, [{ type: "italic" }]) : text(value, [{ type: "bold" }, { type: "italic" }]);
}

/**
 * Take the paragraphs meant for the chapter's lead-ins out of the incoming
 * blocks. The Writer either starts its paragraph with the lead-in
 * ("Abstract—Sustained attention…") or sends the bare label as a block of
 * its own, followed by the paragraph. Both fill the template's line instead
 * of standing next to it.
 */
function fillLeadIns(existing: Node[], incoming: Node[]): { rest: Node[]; fills: Map<Node, Node> } {
  const rest = [...incoming];
  const fills = new Map<Node, Node>();
  for (const placeholder of existing) {
    const label = leadIn(placeholder);
    if (label === null) continue;
    for (let i = 0; i < rest.length; i += 1) {
      const node = rest[i];
      if (node.type !== "paragraph" && node.type !== "heading") continue;
      const raw = inlineText(node);
      const m = raw.match(new RegExp(`^(\\s*)(${label})\\s*(—|–|-{1,2}|:)?\\s*`, "iu"));
      if (!m) continue;
      const after = raw.slice(m[0].length);
      if (after.trim() && m[3] && node.type === "paragraph") {
        // "Abstract—Text…": cut the label off the first run and keep the rest of the paragraph.
        const [first, ...others] = node.content ?? [];
        if (first?.type !== "text" || (first.text ?? "").length < m[0].length) continue;
        const tail = (first.text ?? "").slice(m[0].length);
        fills.set(placeholder, paragraph(leadInRun(placeholder), ...(tail ? [{ ...first, text: tail }] : []), ...others));
        rest.splice(i, 1);
        break;
      }
      const next = rest[i + 1];
      if (!after.trim() && next?.type === "paragraph" && inlineText(next).trim()) {
        fills.set(placeholder, paragraph(leadInRun(placeholder), ...(next.content ?? [])));
        rest.splice(i, 2);
        break;
      }
    }
  }
  return { rest, fills };
}

/** The numbering a heading starts with: "2.1" of "2.1 Landasan Teori", "iii" of "III. METHOD", "bab ii". */
function numberOf(key: string): string | null {
  const m = key.match(/^(bab\s+[ivxlc]+)\b/) ?? key.match(/^(\d+(?:\.\d+)*)\.?\s/) ?? key.match(/^([ivxlc]+|[a-z])\.\s/);
  return m ? m[1] : null;
}

/**
 * File generated blocks into a chapter that already has headings (a template
 * outline, or sections written earlier), so that no section appears twice.
 *
 * An incoming heading takes an existing one when
 *  - the text is the same: its paragraphs go under the existing heading and
 *    replace the empty placeholder paragraph below it; or
 *  - the existing section is still empty, on the same level, and carries the
 *    same number ("1. Pendahuluan" for "1. Introduction") or, unnumbered,
 *    starts alike ("Abstrak" for "Abstract"): the new wording replaces it; or
 *  - the existing heading is one of `placeholders`, headings that only stand
 *    in for a real one such as the "Title" of a template.
 * Other new headings (a subsection, say) stay with the section written before
 * them; blocks that come before any known heading go in at `cursor` (an index
 * into `existing`).
 *
 * A template's lead-in lines ("Abstract—", "Keywords:") are filled the same
 * way, see fillLeadIns().
 *
 * Returns null when nothing incoming has a place in the chapter: the caller
 * then inserts at the cursor as usual.
 */
export function mergeBlocks(existing: Node[], all: Node[], cursor: number, placeholders: string[] = []): Node[] | null {
  const { rest: incoming, fills } = fillLeadIns(existing, all);
  const standIns = new Set(placeholders.map((p) => p.toLowerCase().replace(/\s+/g, " ").trim()));
  const used = new Set<Node>();
  const free = (n: Node) => n.type === "heading" && !used.has(n);
  /** No text between this heading and the next one. */
  const empty = (n: Node) => {
    for (let i = existing.indexOf(n) + 1; i < existing.length && existing[i].type !== "heading"; i += 1) {
      if (!isEmptyParagraph(existing[i])) return false;
    }
    return true;
  };
  const replaces = (key: string, node: Node, n: Node) => {
    if (!free(n) || n.attrs?.level !== node.attrs?.level) return false;
    const old = headingKey(n)!;
    if (standIns.has(old)) return true;
    if (!empty(n)) return false;
    const [a, b] = [numberOf(key), numberOf(old)];
    return a !== null || b !== null ? a === b : key.slice(0, 4) === old.slice(0, 4);
  };

  const lead: Node[] = [];
  const sections: { under: Node; body: Node[]; rename?: Node }[] = [];
  for (const node of incoming) {
    const key = headingKey(node);
    const same = key === null ? undefined : existing.find((n) => free(n) && headingKey(n) === key);
    const replaced = key === null || same ? undefined : existing.find((n) => replaces(key, node, n));
    const under = same ?? replaced;
    if (under) {
      used.add(under);
      sections.push({ under, body: [], ...(replaced ? { rename: node } : {}) });
    } else (sections[sections.length - 1]?.body ?? lead).push(node);
  }
  if (!sections.length && !fills.size) return null;

  const out = [...existing];
  out.splice(Math.min(Math.max(cursor, 0), out.length), 0, ...lead);
  for (const { under, body, rename } of sections) {
    const index = out.indexOf(under);
    // The new heading keeps the formatting of the one it replaces (alignment) and brings its own text.
    if (rename) out[index] = { ...under, content: rename.content };
    if (!body.length) continue;
    // The section's own text ends at the next heading of any level.
    let end = index + 1;
    while (end < out.length && out[end].type !== "heading") end += 1;
    const kept = out.slice(index + 1, end).filter((n) => !isEmptyParagraph(n));
    // New text goes before the lead-in lines that close a section ("Keywords:" below an abstract).
    const closing = kept.findIndex((n) => leadIn(n) !== null);
    const split = closing < 0 ? kept.length : closing;
    out.splice(index + 1, end - index - 1, ...kept.slice(0, split), ...body, ...kept.slice(split));
  }
  for (const [placeholder, filled] of fills) out[out.indexOf(placeholder)] = filled;
  return out;
}

/** Sentences as inline content, one citation node per supporting passage. */
function sentenceNodes(sentences: DraftSentence[]): Node[] {
  const content: Node[] = [];
  sentences.forEach((sentence) => {
    const body = sentence.text.trim();
    if (!body) return;
    // Put citations before the closing punctuation: "… primary care (Luo & Qi, 2009)."
    const m = body.match(/^([\s\S]*?)([.!?]+["')\]]*)$/);
    const [stem, tail] = m && sentence.citations.length ? [m[1], m[2]] : [body, ""];
    content.push(...withMath((content.length ? " " : "") + stem + (sentence.citations.length ? " " : "")));
    // One chip per source: two passages of the same work would read "[1] [1]".
    const cited = sentence.citations.filter((c, k, list) => list.findIndex((x) => x.sid === c.sid) === k);
    cited.forEach((c, k) => {
      if (k > 0) content.push(text(" "));
      content.push(citation(c));
    });
    if (tail) content.push(text(tail));
  });
  return content;
}

const centred = (node: Node): Node => ({ ...node, attrs: { ...node.attrs, textAlign: "center" } });

/** A picture made from a figure: the image and the size it is shown at, in CSS pixels. */
export interface Picture {
  src: string;
  width: number;
  height: number;
  /** What the figure shows, in words; this is what the model reads in the draft. */
  alt: string;
}

/**
 * Convert Writer output into editor content. A table becomes its caption and
 * the table; a figure becomes the picture `picture` made for it and the
 * caption below. A figure without a picture is left out.
 */
export function blocksToNodes(
  blocks: DraftBlock[],
  makeHeading: (level: 1 | 2 | 3, title: string) => Node = heading,
  picture: (figure: FigureSpec) => Picture | null = () => null,
): Node[] {
  return blocks.flatMap<Node>((block) => {
    if (block.type === "heading") {
      const title = block.sentences.map((s) => s.text.trim()).join(" ").trim();
      return title ? [makeHeading(block.level, title)] : [];
    }
    const content = sentenceNodes(block.sentences);
    const caption = content.length ? [centred(paragraph(...content))] : [];
    if (block.type === "table") {
      if (!block.table?.header.length) return [];
      const row = (cells: string[], type: "tableHeader" | "tableCell"): Node => ({
        type: "tableRow",
        content: cells.map((cell) => ({ type, attrs: { colspan: 1, rowspan: 1 }, content: [cell.trim() ? paragraph(...withMath(cell.trim())) : paragraph()] })),
      });
      return [...caption, { type: "table", content: [row(block.table.header, "tableHeader"), ...block.table.rows.map((r) => row(r, "tableCell"))] }];
    }
    if (block.type === "figure") {
      const made = block.figure ? picture(block.figure) : null;
      return made ? [{ type: "image", attrs: { src: made.src, alt: made.alt, title: null, width: made.width, height: made.height } }, ...caption] : [];
    }
    return content.length ? [paragraph(...content)] : [];
  });
}
