/**
 * Helpers for the editor's JSON document, shared by the browser and the
 * server. A citation is an inline node that carries the source id and the
 * verbatim passage it relies on; in plain text it becomes `[[cite:s0012]]`,
 * which is what the model sees in the ledger.
 */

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
  type: "heading" | "paragraph";
  level: 1 | 2 | 3;
  sentences: DraftSentence[];
}

const headingKey = (node: Node): string | null =>
  node.type === "heading" ? inlineText(node).toLowerCase().replace(/\s+/g, " ").trim() : null;

const isEmptyParagraph = (node: Node): boolean => node.type === "paragraph" && !inlineText(node).trim();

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
 * Returns null when no incoming heading has a place in the chapter: the
 * caller then inserts at the cursor as usual.
 */
export function mergeBlocks(existing: Node[], incoming: Node[], cursor: number, placeholders: string[] = []): Node[] | null {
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
  if (!sections.length) return null;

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
    out.splice(index + 1, end - index - 1, ...kept, ...body);
  }
  return out;
}

/** Convert Writer output into editor content, one citation node per supporting passage. */
export function blocksToNodes(blocks: DraftBlock[], makeHeading: (level: 1 | 2 | 3, title: string) => Node = heading): Node[] {
  return blocks
    .map<Node | null>((block) => {
      if (block.type === "heading") {
        const title = block.sentences.map((s) => s.text.trim()).join(" ").trim();
        return title ? makeHeading(block.level, title) : null;
      }
      const content: Node[] = [];
      block.sentences.forEach((sentence, i) => {
        const body = sentence.text.trim();
        if (!body) return;
        // Put citations before the closing punctuation: "… primary care (Luo & Qi, 2009)."
        const m = body.match(/^([\s\S]*?)([.!?]+["')\]]*)$/);
        const [stem, tail] = m && sentence.citations.length ? [m[1], m[2]] : [body, ""];
        content.push(...withMath((i > 0 ? " " : "") + stem + (sentence.citations.length ? " " : "")));
        sentence.citations.forEach((c, k) => {
          if (k > 0) content.push(text(" "));
          content.push(citation(c));
        });
        if (tail) content.push(text(tail));
      });
      return content.length ? paragraph(...content) : null;
    })
    .filter((n): n is Node => n !== null);
}
