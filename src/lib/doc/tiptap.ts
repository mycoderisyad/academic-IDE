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

const keySet = (values: string[]): Set<string> => new Set(values.map((v) => v.toLowerCase().replace(/\s+/g, " ").trim()));

/** Headings every paper has. None of them is the title of one. */
const SECTION_NAME =
  /^(abstract|abstrak|introduction|pendahuluan|background|literature review|related work|methods?|methodology|materials and methods|metode( penelitian)?|results?|results and discussion|findings|hasil( dan pembahasan)?|(general )?discussion|pembahasan|conclusions?|kesimpulan|penutup|limitations.*|references?|reference list|daftar pustaka|bibliography|acknowledge?ments?|appendix.*|lampiran.*|keywords|kata kunci|kata pengantar|preface)$/;

/** True when a level 1 heading can be the title of the document: not numbered, and not the name of a section. */
function isTitle(key: string): boolean {
  return numberOf(key) === null && !SECTION_NAME.test(key);
}

/**
 * Take the headings named in `unused` out of a chapter, each only when no
 * text stands under it. A heading with subsections goes only when they go
 * too. `cursor` moves with what is removed before it.
 */
function withoutUnused(existing: Node[], unused: string[], cursor: number): { existing: Node[]; cursor: number } {
  const names = keySet(unused);
  if (!names.size) return { existing, cursor };
  const drop = new Set<number>();
  existing.forEach((node, i) => {
    const key = headingKey(node);
    if (key === null || !names.has(key)) return;
    const level = Number(node.attrs?.level ?? 1);
    const own = [i];
    for (let j = i + 1; j < existing.length; j += 1) {
      const below = existing[j];
      const belowKey = headingKey(below);
      if (belowKey !== null) {
        if (Number(below.attrs?.level ?? 1) <= level) break;
        // A subsection that stays keeps its parent.
        if (!names.has(belowKey)) return;
      } else if (!isEmptyParagraph(below)) return;
      own.push(j);
    }
    own.forEach((j) => drop.add(j));
  });
  if (!drop.size) return { existing, cursor };
  return {
    existing: existing.filter((_, i) => !drop.has(i)),
    cursor: cursor - [...drop].filter((i) => i < cursor).length,
  };
}

/** One chapter of the document, as the editor holds it. */
export interface Chapter {
  did: string;
  content: Node[];
}

/**
 * Split generated blocks over the chapters they belong to. A paper written
 * in one go carries parts that a template keeps in chapters of their own
 * (the abstract of an APA paper, the title on its title page): without this
 * they would stand a second time in the chapter the text was written for.
 *
 *  - A heading the target chapter does not have, and another chapter has,
 *    goes to that chapter with the text below it. Where that chapter closes
 *    with a lead-in line ("Keywords:"), the part ends with that line, since
 *    what follows an abstract often has no heading of its own.
 *  - The title that takes the place of the target's stand-in title also
 *    replaces the same stand-in in the other chapters; a second copy of the
 *    title in the text is left out.
 *
 * Returns the blocks per chapter id; the target chapter is always present.
 */
export function routeBlocks(target: string, chapters: Chapter[], incoming: Node[], placeholders: string[] = []): Map<string, Node[]> {
  const out = new Map<string, Node[]>([[target, []]]);
  const home = chapters.find((c) => c.did === target);
  const others = chapters.filter((c) => c.did !== target);
  if (!home || !others.length) return out.set(target, incoming);
  const standIns = keySet(placeholders);
  const standsIn = (c: Chapter) => c.content.some((n) => n.attrs?.level === 1 && standIns.has(headingKey(n) ?? ""));
  const homeKeys = new Set(home.content.map(headingKey));
  const add = (did: string, node: Node) => {
    const list = out.get(did);
    if (list) list.push(node);
    else out.set(did, [node]);
  };
  /** The chapter opens with a heading that is still empty and reads like `key` ("Abstrak" for "Abstract"). */
  const opensAlike = (c: Chapter, level: number, key: string) => {
    const first = c.content.findIndex((n) => n.type === "heading");
    const old = first < 0 ? null : headingKey(c.content[first]);
    if (!old || standIns.has(old) || Number(c.content[first].attrs?.level ?? 1) !== level) return false;
    if (numberOf(key) !== null || numberOf(old) !== null || key.slice(0, 4) !== old.slice(0, 4)) return false;
    return c.content.slice(first + 1).every((n) => isEmptyParagraph(n));
  };

  let dest = target;
  let destLevel = 0;
  /** Blocks the part filed elsewhere still takes. */
  let left = Infinity;
  let title: string | null = null;
  incoming.forEach((node, i) => {
    const key = headingKey(node);
    if (key === null) {
      add(dest, node);
      if (dest !== target && (left -= 1) <= 0) dest = target;
      return;
    }
    const level = Number(node.attrs?.level ?? 1);
    // The title again, as a paper repeats it above its first page of text.
    if (key === title) return;
    if (dest !== target && level > destLevel) return add(dest, node);
    dest = target;
    left = Infinity;
    if (homeKeys.has(key)) return add(target, node);
    if (title === null && level === 1 && isTitle(key) && standsIn(home)) {
      title = key;
      for (const c of chapters) if (c === home || standsIn(c)) add(c.did, node);
      return;
    }
    const chapter = others.find((c) => c.content.some((n) => headingKey(n) === key)) ?? others.find((c) => opensAlike(c, level, key));
    if (!chapter) return add(target, node);
    dest = chapter.did;
    destLevel = level;
    add(dest, node);
    const closing = chapter.content.map(leadIn).filter((l): l is string => l !== null).pop();
    if (!closing) return;
    // Up to the paragraph that fills the chapter's closing line; without one, a single paragraph.
    left = 1;
    for (let j = i + 1; j < incoming.length && incoming[j].type !== "heading"; j += 1) {
      if (inlineText(incoming[j]).trim().toLowerCase().startsWith(closing)) {
        left = j - i;
        break;
      }
    }
  });
  return out;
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
 * `unused` names headings of the chapter the finished text has no use for
 * (the "Participants" of a template in a literature review): they are taken
 * out when nothing was written under them.
 *
 * Returns null when nothing incoming has a place in the chapter: the caller
 * then inserts at the cursor as usual.
 */
export function mergeBlocks(before: Node[], all: Node[], at: number, placeholders: string[] = [], unused: string[] = []): Node[] | null {
  const { existing, cursor } = withoutUnused(before, unused, at);
  const { rest: incoming, fills } = fillLeadIns(existing, all);
  const standIns = keySet(placeholders);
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
    // A stand-in title is taken by a title, not by the heading of a section ("Conclusion" in an APA paper).
    if (standIns.has(old)) return isTitle(key);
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
  if (!sections.length && !fills.size && existing.length === before.length) return null;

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
