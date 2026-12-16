import { heading, paragraph, type Node } from "../doc/tiptap";

/**
 * Document templates. Each template creates the chapters of the document
 * with their headings in place, so the Writer and the Reviewer know the
 * intended structure from the first request.
 */

export interface TemplateChapter {
  title: string;
  /** [level, text] pairs. */
  outline: [1 | 2 | 3, string][];
  /** Page numbering of this part; chapters are numbered 1, 2, 3 unless stated. */
  numbering?: "none" | "roman" | "arabic";
}

export interface Template {
  id: string;
  label: string;
  description: string;
  chapters: TemplateChapter[];
}

const h = (level: 1 | 2 | 3, text: string): [1 | 2 | 3, string] => [level, text];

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
    description: "Front matter with roman page numbers (i, ii, iii), then five chapters numbered 1, 2, 3.",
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
    description: "IMRaD structure in a single document.",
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

export function chapterDoc(chapter: TemplateChapter): Node {
  if (!chapter.outline.length) return { type: "doc", content: [paragraph()] };
  const content: Node[] = [];
  for (const [level, text] of chapter.outline) {
    content.push(heading(level, text));
    if (level > 1) content.push(paragraph());
  }
  return { type: "doc", content };
}
