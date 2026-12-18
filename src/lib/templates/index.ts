import { heading, paragraph, text, type DraftBlock, type Node } from "../doc/tiptap";

/**
 * Document templates. Each template creates the chapters of the document
 * with their headings in place, sets the citation style and the page, and
 * gives the Writer the conventions of that format, so generated text arrives
 * in the shape the template asks for.
 */

type Level = 0 | 1 | 2 | 3;

export interface TemplateChapter {
  title: string;
  /** [level, text] pairs. Level 0 is a plain paragraph, e.g. the "Abstract—" line of an IEEE paper. */
  outline: [Level, string][];
  /** Page numbering of this part; chapters are numbered 1, 2, 3 unless stated. */
  numbering?: "none" | "roman" | "arabic";
  /** The plain lines of this part are centred, as on a title page. */
  centredLines?: boolean;
}

export interface Template {
  id: string;
  label: string;
  description: string;
  chapters: TemplateChapter[];
  /** Citation style a new project starts with. */
  citationStyle?: "apa" | "ieee" | "chicago" | "harvard";
  /** Page a new project starts with. */
  pageSetup?: { size: "A4" | "Letter" | "Legal"; orientation: "portrait" | "landscape"; margin: number };
  /** Heading levels that are centred in this format. */
  centered?: (1 | 2 | 3)[];
  /** Level 1 headings stay as typed. Without this they are shown in capitals, as a thesis sets its chapter titles. */
  plainTitle?: boolean;
  /** Heading of the generated reference list. */
  referencesTitle?: string;
  /** Conventions of the format, given to the Writer with every request. */
  guide?: string;
}

const h = (level: Level, value: string): [Level, string] => [level, value];

const A4 = { size: "A4", orientation: "portrait", margin: 2.54 } as const;
const LETTER = { size: "Letter", orientation: "portrait", margin: 2.54 } as const;

export const TEMPLATES: Template[] = [
  {
    id: "blank",
    label: "Blank document",
    description: "One empty chapter.",
    chapters: [{ title: "Chapter 1", outline: [] }],
  },
  {
    id: "skripsi",
    label: "Skripsi / thesis",
    description: "Front matter with roman page numbers (i, ii, iii), then five chapters numbered 1, 2, 3. APA citations.",
    citationStyle: "apa",
    pageSetup: A4,
    referencesTitle: "Daftar Pustaka",
    guide: [
      "Write in formal academic Indonesian (bahasa baku), impersonal, without \"saya\" or \"kami\".",
      "Chapter headings are level 1 in capitals (BAB II TINJAUAN PUSTAKA). Sub-chapters are level 2 numbered chapter.section (2.1 Landasan Teori); below that level 3 numbered 2.1.1.",
      "Continue the numbering that already exists in the chapter; never restart it or skip a number.",
      "Foreign terms are kept in their original language; give the Indonesian explanation at first use.",
    ].join("\n"),
    chapters: [
      { title: "Halaman Judul", outline: [h(1, "Judul Skripsi")], numbering: "none" },
      { title: "Kata Pengantar", outline: [h(1, "Kata Pengantar")], numbering: "roman" },
      { title: "Abstrak", outline: [h(1, "Abstrak")], numbering: "roman" },
      {
        title: "BAB I Pendahuluan",
        outline: [
          h(1, "BAB I PENDAHULUAN"),
          h(2, "1.1 Latar Belakang"),
          h(2, "1.2 Identifikasi Masalah"),
          h(2, "1.3 Batasan Masalah"),
          h(2, "1.4 Rumusan Masalah"),
          h(2, "1.5 Tujuan Penelitian"),
          h(2, "1.6 Manfaat Penelitian"),
        ],
      },
      {
        title: "BAB II Tinjauan Pustaka",
        outline: [
          h(1, "BAB II TINJAUAN PUSTAKA"),
          h(2, "2.1 Landasan Teori"),
          h(2, "2.2 Penelitian Terdahulu"),
          h(2, "2.3 Kerangka Pemikiran"),
        ],
      },
      {
        title: "BAB III Metode Penelitian",
        outline: [
          h(1, "BAB III METODE PENELITIAN"),
          h(2, "3.1 Jenis dan Pendekatan Penelitian"),
          h(2, "3.2 Lokasi dan Waktu Penelitian"),
          h(2, "3.3 Data dan Sumber Data"),
          h(2, "3.4 Teknik Pengumpulan Data"),
          h(2, "3.5 Teknik Analisis Data"),
        ],
      },
      {
        title: "BAB IV Hasil dan Pembahasan",
        outline: [h(1, "BAB IV HASIL DAN PEMBAHASAN"), h(2, "4.1 Hasil Penelitian"), h(2, "4.2 Pembahasan")],
      },
      {
        title: "BAB V Penutup",
        outline: [h(1, "BAB V PENUTUP"), h(2, "5.1 Kesimpulan"), h(2, "5.2 Saran")],
      },
    ],
  },
  {
    id: "jurnal",
    label: "Journal article",
    description: "IMRaD structure in a single document. APA citations.",
    citationStyle: "apa",
    pageSetup: A4,
    plainTitle: true,
    guide: [
      "IMRaD structure: Introduction, Methods, Results, Discussion, Conclusion. Section headings are level 2 with Arabic numbers (2. Methods); subsections are level 3 numbered 2.1.",
      "The abstract is one paragraph of at most 250 words without citations.",
      "Methods and Results are written in the past tense; Results report findings without interpreting them, interpretation belongs in the Discussion.",
    ].join("\n"),
    chapters: [
      {
        title: "Article",
        outline: [
          h(1, "Title"),
          h(2, "Abstract"),
          h(2, "1. Introduction"),
          h(2, "2. Methods"),
          h(2, "3. Results"),
          h(2, "4. Discussion"),
          h(2, "5. Conclusion"),
        ],
      },
    ],
  },
  {
    id: "ieee",
    label: "IEEE paper",
    description: "IEEE article: Abstract and Index Terms, sections numbered I, II, III in capitals, numbered citations [1]. US Letter, single column.",
    citationStyle: "ieee",
    pageSetup: { size: "Letter", orientation: "portrait", margin: 1.9 },
    centered: [1, 2],
    plainTitle: true,
    referencesTitle: "REFERENCES",
    guide: [
      "Level 1 is only the paper title, in title case (capitals and lowercase), never all capitals. Section headings are level 2: a Roman numeral, a period, and the title in capitals (III. METHOD). Subsections are level 3: a capital letter, a period, and the title in title case (A. Data Collection).",
      "Acknowledgment and References headings carry no numeral.",
      "The abstract is a single paragraph of 150 to 250 words that begins with \"Abstract—\", with no citations, abbreviations left undefined, or displayed equations. It is followed by one paragraph that begins with \"Index Terms—\" and lists terms in alphabetical order, only the first capitalised.",
      "Refer to sections as Section II or Section III-A. Concise technical English; define every abbreviation at first use.",
      "Tables are numbered with Roman numerals and their caption stands above the table in capitals: \"TABLE I\" followed by the title. Figure captions stand below the figure and begin with \"Fig. 1.\". In the text write \"Fig. 1\" (also at the start of a sentence) and \"Table I\".",
      "Equations are numbered consecutively and referred to as (1), not Eq. (1). A conclusion does not repeat the abstract.",
    ].join("\n"),
    chapters: [
      {
        title: "Paper",
        outline: [
          h(1, "Paper Title"),
          h(0, "Abstract—"),
          h(0, "Index Terms—"),
          h(2, "I. INTRODUCTION"),
          h(2, "II. RELATED WORK"),
          h(2, "III. METHOD"),
          h(2, "IV. RESULTS"),
          h(2, "V. DISCUSSION"),
          h(2, "VI. CONCLUSION"),
          h(2, "ACKNOWLEDGMENT"),
        ],
      },
    ],
  },
  {
    id: "apa",
    label: "APA 7 paper",
    description: "APA 7th edition paper: title page, abstract on its own page, centred bold main headings, author-date citations. US Letter, 2.54 cm margins.",
    citationStyle: "apa",
    pageSetup: LETTER,
    centered: [1],
    plainTitle: true,
    referencesTitle: "References",
    guide: [
      "Headings are not numbered. Level 1 is centred, bold, title case (Method, Results, Discussion). Level 2 is flush left, bold, title case (Participants). Level 3 is flush left, bold italic, title case.",
      "The introduction has no \"Introduction\" heading: the body starts with the paper title as a level 1 heading, then the opening paragraphs.",
      "The abstract is one paragraph of at most 250 words without citations, followed by a line that begins with \"Keywords:\".",
      "Use bias-free language, the past tense for what studies did and found, and report statistics in APA form with italic symbols, e.g. $M = 3.2$, $SD = 0.8$, $p = .03$.",
    ].join("\n"),
    chapters: [
      {
        // Student title page (APA 7, section 2.3): the title three or four lines down, one blank line, then one line each.
        title: "Title page",
        centredLines: true,
        outline: [
          h(0, ""),
          h(0, ""),
          h(0, ""),
          h(1, "Paper Title"),
          h(0, ""),
          h(0, "Author Name"),
          h(0, "Department, University"),
          h(0, "Course Number: Course Name"),
          h(0, "Instructor Name"),
          h(0, "Due Date"),
        ],
      },
      { title: "Abstract", outline: [h(1, "Abstract"), h(0, ""), h(0, "Keywords: ")] },
      {
        title: "Paper",
        outline: [
          h(1, "Paper Title"),
          h(0, ""),
          h(1, "Method"),
          h(2, "Participants"),
          h(2, "Procedure"),
          h(1, "Results"),
          h(1, "Discussion"),
        ],
      },
    ],
  },
  {
    id: "harvard",
    label: "Harvard-style report",
    description: "Report or essay with Harvard (author-date) citations and a reference list. Harvard has no single official manual; this follows the common university form. A4.",
    citationStyle: "harvard",
    pageSetup: A4,
    plainTitle: true,
    referencesTitle: "Reference List",
    guide: [
      "Section headings are level 2 with Arabic numbers (2. Literature Review); subsections are level 3 numbered 2.1. Level 1 is only the title.",
      "Formal British academic register in the third person. Each paragraph makes one point and links it to the evidence.",
      "Attribute every idea taken from a source; prefer paraphrase to direct quotation.",
    ].join("\n"),
    chapters: [
      {
        title: "Report",
        outline: [
          h(1, "Report Title"),
          h(2, "1. Introduction"),
          h(2, "2. Literature Review"),
          h(2, "3. Methodology"),
          h(2, "4. Findings and Discussion"),
          h(2, "5. Conclusion"),
        ],
      },
    ],
  },
  {
    id: "buku",
    label: "Book",
    description: "Preface and three chapters to start from.",
    chapters: [
      { title: "Preface", outline: [h(1, "Preface")], numbering: "roman" },
      { title: "Chapter 1", outline: [h(1, "Chapter 1"), h(2, "1.1 Overview")] },
      { title: "Chapter 2", outline: [h(1, "Chapter 2"), h(2, "2.1 Overview")] },
      { title: "Chapter 3", outline: [h(1, "Chapter 3"), h(2, "3.1 Overview")] },
    ],
  },
  {
    id: "laporan",
    label: "Report",
    description: "Executive summary, background, findings, recommendations.",
    chapters: [
      {
        title: "Report",
        outline: [
          h(1, "Report Title"),
          h(2, "Executive Summary"),
          h(2, "1. Background"),
          h(2, "2. Method"),
          h(2, "3. Findings"),
          h(2, "4. Recommendations"),
        ],
      },
    ],
  },
];

export function getTemplate(id: string): Template {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}

/** A heading as this template sets it: centred where the format asks for it. */
export function templateHeading(template: Template | undefined, level: 1 | 2 | 3, value: string): Node {
  const node = heading(level, value);
  return template?.centered?.includes(level) ? { ...node, attrs: { ...node.attrs, textAlign: "center" } } : node;
}

export function chapterDoc(chapter: TemplateChapter, template?: Template): Node {
  if (!chapter.outline.length) return { type: "doc", content: [paragraph()] };
  const content: Node[] = [];
  for (const [level, value] of chapter.outline) {
    if (level === 0) {
      const line = value ? paragraph(text(value)) : paragraph();
      content.push(chapter.centredLines ? { ...line, attrs: { textAlign: "center" } } : line);
      continue;
    }
    content.push(templateHeading(template, level, value));
    if (level > 1) content.push(paragraph());
  }
  return { type: "doc", content };
}

/** Level 1 headings that stand in for the real title; the Writer's title replaces them. */
export function titlePlaceholders(templateId: string): string[] {
  const stand = /^(title|paper title|report title|judul skripsi)$/i;
  return getTemplate(templateId)
    .chapters.flatMap((c) => c.outline)
    .filter(([level, value]) => level === 1 && stand.test(value))
    .map(([, value]) => value);
}

/** Plain lines of a template that stand in for what only the author knows: "Author Name", "Due Date". */
export function standInLines(templateId: string): string[] {
  return getTemplate(templateId)
    .chapters.flatMap((c) => c.outline)
    .filter(([level, value]) => level === 0 && value.trim() && !/(—|:)\s*$/.test(value))
    .map(([, value]) => value);
}

const plain = (value: string) => value.toLowerCase().replace(/\s+/g, " ").replace(/[.:]+$/, "").trim();

/** The heading of a reference list, with or without a number in front. */
const REFERENCE_LIST = /^(?:[\divxlc]+\.?\s+)?(references?|reference list|daftar pustaka|daftar referensi|bibliography|works cited)$/;

/**
 * Take out of a proposal what would stand twice, or not belong, in a document
 * of this template:
 *  - a reference list: the editor builds it from the citations;
 *  - the template's stand-in lines written out as text ("Author Name");
 *  - the title a second time (a paper repeats it above its first page of text,
 *    the template already has both places);
 *  - headings at the end with nothing below them.
 */
export function tidyBlocks(templateId: string, blocks: DraftBlock[]): DraftBlock[] {
  const said = (b: DraftBlock) => plain(b.sentences.map((s) => s.text).join(" "));
  // The last one is the line an APA project made before the title page was corrected still has.
  const standIns = new Set([...standInLines(templateId), "Course, Instructor, Date"].map(plain));
  const listTitle = plain(referencesTitle(templateId));
  const out: DraftBlock[] = [];
  const titles = new Set<string>();
  let skipping = false;
  for (const block of blocks) {
    if (block.type === "heading") {
      const key = said(block);
      skipping = key === listTitle || REFERENCE_LIST.test(key);
      if (skipping) continue;
      if (block.level === 1) {
        if (titles.has(key)) continue;
        titles.add(key);
      }
    } else if (skipping) continue;
    else if (block.type === "paragraph" && standIns.has(said(block)) && !block.sentences.some((s) => s.citations.length)) continue;
    out.push(block);
  }
  // A proposal of headings only (a title, say) is kept as it is.
  if (!out.some((b) => b.type !== "heading")) return out;
  while (out.length && out[out.length - 1].type === "heading") out.pop();
  return out;
}

/** True when level 1 headings of this template are shown as typed, not in capitals. */
export const plainTitle = (templateId: string): boolean => Boolean(getTemplate(templateId).plainTitle);

export const referencesTitle = (templateId: string): string => getTemplate(templateId).referencesTitle ?? "References";

/** What the Writer is told about the format of this project. Empty for a template without conventions. */
export function writerGuide(templateId: string): string {
  const template = getTemplate(templateId);
  if (!template.guide) return "";
  return `Document format: ${template.label}. Follow its conventions:\n${template.guide
    .split("\n")
    .map((line) => `- ${line}`)
    .join("\n")}`;
}
