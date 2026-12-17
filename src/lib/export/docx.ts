import {
  AlignmentType,
  Document,
  Footer,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Math as DocxMath,
  MathFraction,
  MathIntegral,
  MathRadical,
  MathRun,
  MathSubScript,
  MathSubSuperScript,
  MathSum,
  MathSuperScript,
  NumberFormat,
  Packer,
  PageBreak,
  PageNumber,
  PageOrientation,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  convertMillimetersToTwip,
  type IRunOptions,
  type MathComponent,
} from "docx";
import { buildBibliography, inText, type CitationStyle, type CiteSource } from "../citations/format";
import { parseLatex, type MathNode } from "../doc/latex";
import { citedSids, type Node } from "../doc/tiptap";

/**
 * Export the whole project as one Word document: chapters in order, each on
 * a new page, citations rendered in the chosen style, reference list at the
 * end. Uses the same citation formatter as the editor. Every chapter is its
 * own Word section, so page numbers follow the chapter's setting (none,
 * i ii iii, or 1 2 3) and restart where the setting changes, as in the editor.
 */

export type PageNumbering = "none" | "roman" | "arabic";

export interface ExportInput {
  title: string;
  documents: { title: string; contentJson: Node; numbering?: PageNumbering }[];
  sources: CiteSource[];
  style: CitationStyle;
  pageSetup: { size: "A4" | "Letter" | "Legal"; orientation: "portrait" | "landscape"; margin: number };
  referencesTitle: string;
  /** Level 1 headings stay as typed instead of in capitals. */
  plainTitle?: boolean;
}

const PAPER_MM = { A4: [210, 297], Letter: [215.9, 279.4], Legal: [215.9, 355.6] } as const;
const FONT = "Times New Roman";
const ALIGN: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
};
const HEADING = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3] as const;

interface Ctx {
  sources: Map<string, CiteSource>;
  numbers: Map<string, number>;
  style: CitationStyle;
  plainTitle: boolean;
}

/**
 * A picture stored in the document as a PNG data address (the figures the
 * Writer draws). Pictures that only link to an address on the web are not
 * fetched and are left out of the Word file.
 */
function picture(node: Node): ImageRun | null {
  const m = String(node.attrs?.src ?? "").match(/^data:image\/png;base64,(.+)$/);
  if (!m) return null;
  const data = Buffer.from(m[1], "base64");
  // A PNG states its size in the IHDR chunk: width at byte 16, height at byte 20.
  if (data.length < 24) return null;
  const natural = { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  const width = Math.min(Number(node.attrs?.width) || natural.width, 600);
  const height = Math.round((width * natural.height) / Math.max(1, natural.width));
  return new ImageRun({ type: "png", data, transformation: { width, height } });
}

/** LaTeX as a Word equation (editable in Word's equation editor). */
function mathChildren(nodes: MathNode[]): MathComponent[] {
  const out: MathComponent[] = [];
  for (const node of nodes) {
    switch (node.t) {
      case "run":
        out.push(new MathRun(node.text));
        break;
      case "row":
        out.push(...mathChildren(node.items));
        break;
      case "frac":
        out.push(new MathFraction({ numerator: mathChildren(node.num), denominator: mathChildren(node.den) }));
        break;
      case "sqrt":
        out.push(new MathRadical({ children: mathChildren(node.body), degree: node.degree ? mathChildren(node.degree) : undefined }));
        break;
      case "script": {
        const children = mathChildren(node.base);
        if (node.sub && node.sup) {
          out.push(new MathSubSuperScript({ children, subScript: mathChildren(node.sub), superScript: mathChildren(node.sup) }));
        } else if (node.sub) out.push(new MathSubScript({ children, subScript: mathChildren(node.sub) }));
        else if (node.sup) out.push(new MathSuperScript({ children, superScript: mathChildren(node.sup) }));
        break;
      }
      case "nary": {
        const options = {
          children: mathChildren(node.body),
          subScript: node.sub ? mathChildren(node.sub) : undefined,
          superScript: node.sup ? mathChildren(node.sup) : undefined,
        };
        out.push(node.op === "sum" ? new MathSum(options) : new MathIntegral(options));
        break;
      }
    }
  }
  return out;
}

const equation = (latex: unknown) => new DocxMath({ children: mathChildren(parseLatex(String(latex ?? ""))) });

function runs(nodes: Node[] | undefined, ctx: Ctx, base: Partial<IRunOptions> = {}): (TextRun | PageBreak | DocxMath)[] {
  const out: (TextRun | PageBreak | DocxMath)[] = [];
  for (const node of nodes ?? []) {
    if (node.type === "inlineMath") {
      out.push(equation(node.attrs?.latex));
      continue;
    }
    if (node.type === "citation") {
      const source = ctx.sources.get(String(node.attrs?.sid));
      out.push(new TextRun({ ...base, text: source ? inText(ctx.style, [source], ctx.numbers) : "(?)" }));
      continue;
    }
    if (node.type === "hardBreak") {
      out.push(new TextRun({ ...base, break: 1 }));
      continue;
    }
    if (node.type !== "text" || !node.text) continue;
    const has = (type: string) => node.marks?.some((m) => m.type === type) ?? false;
    const style = node.marks?.find((m) => m.type === "textStyle")?.attrs as
      | { fontFamily?: string; fontSize?: string; color?: string }
      | undefined;
    const size = style?.fontSize ? Math.round(parseFloat(style.fontSize) * 2) : undefined;
    out.push(
      new TextRun({
        ...base,
        text: node.text,
        bold: has("bold") || base.bold,
        italics: has("italic") || base.italics,
        strike: has("strike"),
        underline: has("underline") ? {} : undefined,
        superScript: has("superscript") || undefined,
        subScript: has("subscript") || undefined,
        highlight: has("highlight") ? "yellow" : undefined,
        font: style?.fontFamily?.replace(/["']/g, "") || base.font,
        size: size || base.size,
        color: style?.color?.startsWith("#") ? style.color.slice(1) : undefined,
      }),
    );
  }
  return out;
}

function blocks(nodes: Node[] | undefined, ctx: Ctx, list?: { ordered: boolean; level: number }): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  for (const node of nodes ?? []) {
    const align = ALIGN[String(node.attrs?.textAlign ?? "")];
    switch (node.type) {
      case "heading": {
        const level = Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1)));
        out.push(
          new Paragraph({
            heading: HEADING[level - 1],
            alignment: align ?? (level === 1 ? AlignmentType.CENTER : AlignmentType.LEFT),
            spacing: { before: 240, after: 120, line: 360 },
            children: runs(node.content, ctx, {
              bold: true,
              italics: level === 3,
              font: FONT,
              color: "000000",
              size: level === 1 ? 28 : 24,
              allCaps: level === 1 && !ctx.plainTitle,
            }),
          }),
        );
        break;
      }
      case "paragraph":
        out.push(
          new Paragraph({
            alignment: align ?? AlignmentType.JUSTIFIED,
            spacing: { line: 360 },
            // Centred lines (captions) start at the margin.
            indent: list || align === AlignmentType.CENTER ? undefined : { firstLine: convertMillimetersToTwip(12.7) },
            bullet: list && !list.ordered ? { level: list.level } : undefined,
            numbering: list?.ordered ? { reference: "ordered", level: list.level } : undefined,
            children: runs(node.content, ctx),
          }),
        );
        break;
      case "blockMath":
        out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 120, after: 120, line: 360 }, children: [equation(node.attrs?.latex)] }));
        break;
      case "bulletList":
      case "orderedList":
        for (const item of node.content ?? []) {
          out.push(...blocks(item.content, ctx, { ordered: node.type === "orderedList", level: (list?.level ?? -1) + 1 }));
        }
        break;
      case "blockquote":
        for (const child of node.content ?? []) {
          out.push(
            new Paragraph({
              alignment: AlignmentType.JUSTIFIED,
              spacing: { line: 360 },
              indent: { left: convertMillimetersToTwip(12.7), right: convertMillimetersToTwip(12.7) },
              children: runs(child.content, ctx),
            }),
          );
        }
        break;
      case "horizontalRule":
        out.push(new Paragraph({ children: [new PageBreak()] }));
        break;
      case "image": {
        const image = picture(node);
        if (image) out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 160, after: 60 }, keepNext: true, children: [image] }));
        break;
      }
      case "table":
        out.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: (node.content ?? []).map(
              (row) =>
                new TableRow({
                  children: (row.content ?? []).map(
                    (cell) =>
                      new TableCell({
                        children: (cell.content ?? []).map(
                          (p) =>
                            new Paragraph({
                              alignment: cell.type === "tableHeader" ? AlignmentType.CENTER : AlignmentType.LEFT,
                              children: runs(p.content, ctx, { bold: cell.type === "tableHeader" }),
                            }),
                        ),
                      }),
                  ),
                }),
            ),
          }),
        );
        break;
      default:
        out.push(...blocks(node.content, ctx, list));
    }
  }
  return out;
}

export async function exportDocx(input: ExportInput): Promise<Buffer> {
  const cited = input.documents.flatMap((d) => citedSids(d.contentJson));
  const { entries, numbers } = buildBibliography(input.style, input.sources, cited);
  const ctx: Ctx = { sources: new Map(input.sources.map((s) => [s.sid, s])), numbers, style: input.style, plainTitle: Boolean(input.plainTitle) };

  const chapters = input.documents.map((doc) => ({
    numbering: doc.numbering ?? "arabic",
    children: blocks(doc.contentJson.content, ctx),
  }));

  // The reference list continues the numbering of the last chapter.
  const children: (Paragraph | Table)[] = [];
  if (entries.length) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        alignment: AlignmentType.CENTER,
        spacing: { before: 240, after: 240, line: 360 },
        children: [new TextRun({ text: input.referencesTitle, bold: true, font: FONT, color: "000000", size: 28, allCaps: !input.plainTitle })],
      }),
    );
    for (const entry of entries) {
      const at = entry.italic ? entry.text.indexOf(entry.italic) : -1;
      const parts =
        at >= 0 && entry.italic
          ? [
              new TextRun({ text: entry.text.slice(0, at) }),
              new TextRun({ text: entry.italic, italics: true }),
              new TextRun({ text: entry.text.slice(at + entry.italic.length) }),
            ]
          : [new TextRun({ text: entry.text })];
      children.push(
        new Paragraph({
          alignment: AlignmentType.LEFT,
          spacing: { line: 360, after: 120 },
          indent: { left: convertMillimetersToTwip(12.7), hanging: convertMillimetersToTwip(12.7) },
          children: parts,
        }),
      );
    }
  }

  const [w, h] = PAPER_MM[input.pageSetup.size];
  const margin = convertMillimetersToTwip(input.pageSetup.margin * 10);
  const page = {
    size: {
      width: convertMillimetersToTwip(w),
      height: convertMillimetersToTwip(h),
      orientation: input.pageSetup.orientation === "landscape" ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
    },
    margin: { top: margin, right: margin, bottom: margin, left: margin },
  };
  // An explicit footer per section: Word would otherwise carry the previous section's footer over.
  const footer = (numbering: PageNumbering) =>
    new Footer({
      children: [
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: numbering === "none" ? [] : [new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 24 })],
        }),
      ],
    });
  if (children.length) chapters.push({ numbering: chapters[chapters.length - 1]?.numbering ?? "arabic", children });

  const document = new Document({
    title: input.title,
    styles: { default: { document: { run: { font: FONT, size: 24 } } } },
    numbering: {
      config: [
        {
          reference: "ordered",
          levels: [0, 1, 2].map((level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: chapters.map((chapter, i) => ({
      properties: {
        page: {
          ...page,
          pageNumbers: {
            start: i === 0 || chapters[i - 1].numbering !== chapter.numbering ? 1 : undefined,
            formatType: chapter.numbering === "roman" ? NumberFormat.LOWER_ROMAN : NumberFormat.DECIMAL,
          },
        },
      },
      footers: { default: footer(chapter.numbering) },
      children: chapter.children,
    })),
  });
  return Packer.toBuffer(document);
}
