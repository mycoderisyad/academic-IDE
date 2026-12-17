import { describe, expect, it } from "vitest";
import { docToText } from "../doc/tiptap";
import { chapterDoc, getTemplate, referencesTitle, TEMPLATES, titlePlaceholders, writerGuide } from "./index";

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
});
