import { describe, expect, it } from "vitest";
import { docToText, type DraftBlock } from "../doc/tiptap";
import { chapterDoc, getTemplate, referencesTitle, standInLines, TEMPLATES, tidyBlocks, titlePlaceholders, writerGuide } from "./index";

const block = (type: DraftBlock["type"], value: string, level: 1 | 2 | 3 = 1): DraftBlock => ({ type, level, sentences: [{ text: value, citations: [] }] });

describe("templates", () => {
  it("have unique ids and at least one chapter", () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    for (const t of TEMPLATES) expect(t.chapters.length).toBeGreaterThan(0);
  });

  it("build an IEEE paper with centred Roman-numbered sections and run-in abstract lines", () => {
    const ieee = getTemplate("ieee");
    const doc = chapterDoc(ieee.chapters[0], ieee);
    const section = doc.content!.find((n) => n.content?.[0]?.text === "I. INTRODUCTION")!;
    expect(section.type).toBe("heading");
    expect(section.attrs).toMatchObject({ level: 2, textAlign: "center" });
    expect(doc.content!.find((n) => n.content?.[0]?.text === "Abstract—")!.type).toBe("paragraph");
    expect(docToText(doc)).toContain("VI. CONCLUSION");
    expect(ieee.citationStyle).toBe("ieee");
    expect(referencesTitle("ieee")).toBe("REFERENCES");
  });

  it("know which title headings are stand-ins", () => {
    expect(titlePlaceholders("jurnal")).toEqual(["Title"]);
    expect(titlePlaceholders("apa")).toEqual(["Paper Title", "Paper Title"]);
    // A chapter heading is real text, not a stand-in.
    expect(titlePlaceholders("skripsi")).toEqual(["Judul Skripsi"]);
    expect(titlePlaceholders("buku")).toEqual([]);
  });

  it("give the Writer the conventions of the format, and nothing for a blank document", () => {
    expect(writerGuide("ieee")).toContain("Roman numeral");
    expect(writerGuide("apa")).toContain("Headings are not numbered");
    expect(writerGuide("skripsi")).toContain("Indonesian");
    expect(writerGuide("blank")).toBe("");
    expect(writerGuide("does-not-exist")).toBe("");
    expect(referencesTitle("skripsi")).toBe("Daftar Pustaka");
  });

  it("set an APA student title page: centred lines, one per fact", () => {
    const apa = getTemplate("apa");
    const page = chapterDoc(apa.chapters[0], apa).content!;
    expect(docToText({ type: "doc", content: page })).toBe("# Paper Title\n\nAuthor Name\n\nDepartment, University\n\nCourse Number: Course Name\n\nInstructor Name\n\nDue Date");
    for (const node of page) expect(node.attrs).toMatchObject({ textAlign: "center" });
    // Run-in lines such as "Keywords:" wait for text; they are not stand-ins.
    expect(standInLines("apa")).toEqual(["Author Name", "Department, University", "Course Number: Course Name", "Instructor Name", "Due Date"]);
    expect(standInLines("ieee")).toEqual([]);
  });

  it("take out of a proposal what the template already has a place for", () => {
    const tidy = tidyBlocks("apa", [
      block("heading", "AI and Learning"),
      block("paragraph", "Author Name"),
      block("paragraph", "Department, University"),
      block("heading", "Abstract"),
      block("paragraph", "The abstract."),
      block("heading", "AI and Learning"),
      block("paragraph", "Introduction."),
      block("heading", "Conclusion"),
      block("paragraph", "The end."),
      block("heading", "References"),
      block("paragraph", "Doo, M. (2026). A meta-analysis."),
    ]);
    expect(tidy.map((b) => b.sentences[0].text)).toEqual(["AI and Learning", "Abstract", "The abstract.", "Introduction.", "Conclusion", "The end."]);
    // Numbered and translated reference lists, and a heading left without text at the end.
    expect(tidyBlocks("skripsi", [block("heading", "5.1 Kesimpulan", 2), block("paragraph", "Akhir."), block("heading", "DAFTAR PUSTAKA")]).length).toBe(2);
    expect(tidyBlocks("jurnal", [block("heading", "5. Conclusion", 2), block("paragraph", "End."), block("heading", "6. References", 2), block("paragraph", "x")]).length).toBe(2);
    expect(tidyBlocks("jurnal", [block("paragraph", "End."), block("heading", "6. Limitations", 2)]).length).toBe(1);
    // A title on its own is a proposal too.
    expect(tidyBlocks("jurnal", [block("heading", "Only a Title")]).length).toBe(1);
  });
});
