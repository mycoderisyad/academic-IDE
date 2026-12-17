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
