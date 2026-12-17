import { describe, expect, it } from "vitest";
import { chapterDoc, getTemplate } from "../templates";
import { docToText, heading, mergeBlocks, paragraph, text, type Node } from "./tiptap";

const p = (value: string) => paragraph(text(value));
const render = (content: Node[]) => docToText({ type: "doc", content });

describe("mergeBlocks", () => {
  const jurnal = getTemplate("jurnal");
  const outline = chapterDoc(jurnal.chapters[0], jurnal).content!;

  it("files a whole article under the template's headings instead of repeating them", () => {
    const merged = mergeBlocks(
      outline,
      [
        heading(2, "Abstract"),
        p("The abstract."),
        heading(2, "1. Introduction"),
        p("First."),
        p("Second."),
        heading(2, "3. Results"),
        heading(3, "3.1 Composition of Seawater"),
        p("Ions."),
        heading(2, "5. Conclusion"),
        p("The end."),
      ],
      1,
    )!;
    expect(render(merged)).toBe(
      [
        "# Title",
        "## Abstract",
        "The abstract.",
        "## 1. Introduction",
        "First.",
        "Second.",
        "## 2. Methods",
        "## 3. Results",
        "### 3.1 Composition of Seawater",
        "Ions.",
        "## 4. Discussion",
        "## 5. Conclusion",
        "The end.",
      ].join("\n\n"),
    );
    // Sections nothing was written for keep their empty paragraph.
    const methods = merged.findIndex((n) => n.content?.[0]?.text === "2. Methods");
    expect(merged[methods + 1]).toEqual(paragraph());
  });

  it("appends to a section that already has text, and matches headings whatever their case", () => {
    const merged = mergeBlocks([heading(2, "1. Introduction"), p("Old."), heading(2, "2. Methods"), paragraph()], [heading(2, "1.  INTRODUCTION"), p("New.")], 0)!;
    expect(render(merged)).toBe("## 1. Introduction\n\nOld.\n\nNew.\n\n## 2. Methods");
  });

  it("puts text that comes before any known heading at the cursor", () => {
    const merged = mergeBlocks([heading(1, "Title"), heading(2, "Abstract"), paragraph()], [p("Lead."), heading(2, "Abstract"), p("A.")], 1)!;
    expect(render(merged)).toBe("# Title\n\nLead.\n\n## Abstract\n\nA.");
  });

  it("lets a real title take the place of the template's stand-in, keeping its formatting", () => {
    const stand: Node = { ...heading(1, "Paper Title"), attrs: { level: 1, textAlign: "center" } };
    const merged = mergeBlocks([stand, heading(2, "Abstract"), paragraph()], [heading(1, "Why the Sea Is Salty"), heading(2, "Abstract"), p("A.")], 1, ["Paper Title"])!;
    expect(render(merged)).toBe("# Why the Sea Is Salty\n\n## Abstract\n\nA.");
    expect(merged[0].attrs).toEqual({ level: 1, textAlign: "center" });
    // Without the stand-in list, an unknown title is new text at the cursor.
    expect(render(mergeBlocks([stand, heading(2, "Abstract")], [heading(1, "Real"), heading(2, "Abstract"), p("A.")], 1)!)).toContain("# Paper Title\n\n# Real");
  });

  it("replaces empty template sections when the Writer words its headings differently", () => {
    const merged = mergeBlocks(
      outline,
      [
        heading(1, "Mengapa Air Laut Asin?"),
        heading(2, "Abstrak"),
        p("Ringkasan."),
        heading(2, "1. Pendahuluan"),
        p("Awal."),
        heading(2, "2. Apa yang membuat air laut asin"),
        p("Ion."),
        heading(2, "5. Kesimpulan"),
        p("Akhir."),
      ],
      1,
      ["Title"],
    )!;
    expect(merged.filter((n) => n.type === "heading").map((n) => n.content![0].text)).toEqual([
      "Mengapa Air Laut Asin?",
      "Abstrak",
      "1. Pendahuluan",
      "2. Apa yang membuat air laut asin",
      "3. Results",
      "4. Discussion",
      "5. Kesimpulan",
    ]);
  });

  it("never renames a section that has text, or one with another number", () => {
    const chapter = [heading(2, "2.1 Landasan Teori"), p("Teori."), heading(2, "2.2 Penelitian Terdahulu"), paragraph()];
    // 2.1 has text: a differently worded 2.1 is new text, not a rename. 2.4 matches no number.
    expect(mergeBlocks(chapter, [heading(2, "2.1 Kajian Teori"), p("X.")], 2)).toBeNull();
    expect(mergeBlocks(chapter, [heading(2, "2.4 Hipotesis"), p("X.")], 2)).toBeNull();
    expect(render(mergeBlocks(chapter, [heading(2, "2.2 Studi Terdahulu"), p("X.")], 2)!)).toBe(
      "## 2.1 Landasan Teori\n\nTeori.\n\n## 2.2 Studi Terdahulu\n\nX.",
    );
  });

  it("leaves the chapter alone when no incoming heading is known", () => {
    expect(mergeBlocks(outline, [heading(2, "6. Limitations"), p("None.")], 1)).toBeNull();
    expect(mergeBlocks(outline, [p("Just a paragraph.")], 1)).toBeNull();
  });
});
