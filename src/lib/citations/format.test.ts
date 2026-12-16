import { describe, expect, it } from "vitest";
import { bibliographyEntry, buildBibliography, inText, parseName, type CiteSource } from "./format";

const luo: CiteSource = {
  sid: "s0001",
  title: "An enhanced two-step floating catchment area (E2SFCA) method for measuring spatial accessibility to primary care physicians.",
  authors: ["Luo, Wei", "Qi, Yi"],
  year: 2009,
  doi: "10.1016/j.healthplace.2009.06.002",
  url: null,
  container: "Health & Place",
};
const trial: CiteSource = {
  sid: "s0002",
  title: "Early Childhood Vitamin D Supplementation",
  authors: ["Hauta-Alus HH", "Valkama SM", "Rosendahl J", "Enlund-Cerullo M"],
  year: 2026,
  doi: null,
  url: "https://example.org/a",
  container: "JAMA network open",
};
const report: CiteSource = { sid: "s0003", title: "Kabupaten Tasikmalaya Dalam Angka 2025", authors: ["Badan Pusat Statistik"], year: 2025, doi: null, url: null, container: null };
const numbers = new Map([["s0002", 1], ["s0001", 2]]);

describe("parseName", () => {
  it("handles the common author formats", () => {
    expect(parseName("Luo, Wei")).toMatchObject({ family: "Luo", given: "Wei" });
    expect(parseName("Wei Luo")).toMatchObject({ family: "Luo", given: "Wei" });
    expect(parseName("Hauta-Alus HH")).toMatchObject({ family: "Hauta-Alus", given: "H H" });
    expect(parseName("UNESCO")).toMatchObject({ family: "UNESCO", literal: true });
  });
});

describe("inText", () => {
  it("formats each style", () => {
    expect(inText("apa", [luo], numbers)).toBe("(Luo & Qi, 2009)");
    expect(inText("apa", [trial], numbers)).toBe("(Hauta-Alus et al., 2026)");
    expect(inText("chicago", [luo], numbers)).toBe("(Luo and Qi 2009)");
    expect(inText("harvard", [luo], numbers)).toBe("(Luo and Qi, 2009)");
    expect(inText("ieee", [luo, trial], numbers)).toBe("[1, 2]");
    expect(inText("apa", [luo, trial], numbers)).toBe("(Luo & Qi, 2009; Hauta-Alus et al., 2026)");
  });

  it("falls back to a short title when there are no authors", () => {
    expect(inText("apa", [{ ...report, authors: [] }], numbers)).toBe('("Kabupaten Tasikmalaya Dalam Angka…", 2025)');
  });
});

describe("bibliography", () => {
  it("writes an APA entry with initials, year, container and DOI link", () => {
    expect(bibliographyEntry("apa", luo, null).text).toBe(
      "Luo, W., & Qi, Y. (2009). An enhanced two-step floating catchment area (E2SFCA) method for measuring spatial accessibility to primary care physicians. Health & Place. https://doi.org/10.1016/j.healthplace.2009.06.002",
    );
  });

  it("writes an IEEE entry with its number", () => {
    expect(bibliographyEntry("ieee", trial, 1).text).toBe(
      '[1] H. H. Hauta-Alus, S. M. Valkama, J. Rosendahl, and M. Enlund-Cerullo, "Early Childhood Vitamin D Supplementation," JAMA network open, 2026. [Online]. Available: https://example.org/a',
    );
  });

  it("keeps organisations intact", () => {
    expect(bibliographyEntry("apa", report, null).text).toBe(
      "Badan Pusat Statistik. (2025). Kabupaten Tasikmalaya Dalam Angka 2025.",
    );
  });

  it("numbers IEEE by first appearance and sorts author-date styles by author", () => {
    const order = ["s0002", "s0001", "s0002"];
    const ieee = buildBibliography("ieee", [luo, trial, report], order);
    expect(ieee.entries.map((e) => e.sid)).toEqual(["s0002", "s0001"]);
    expect(ieee.numbers.get("s0001")).toBe(2);
    const apa = buildBibliography("apa", [luo, trial, report], order);
    expect(apa.entries.map((e) => e.sid)).toEqual(["s0002", "s0001"]); // Hauta-Alus before Luo
    expect(buildBibliography("apa", [luo, trial, report], ["s0003", "s0001"]).entries.map((e) => e.sid)).toEqual(["s0003", "s0001"]);
  });

  it("lists only cited sources", () => {
    expect(buildBibliography("apa", [luo, trial, report], ["s0001"]).entries).toHaveLength(1);
  });
});
