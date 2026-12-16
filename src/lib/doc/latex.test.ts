import { describe, expect, it } from "vitest";
import { mathText, parseLatex } from "./latex";

describe("parseLatex", () => {
  it("parses superscripts and joins plain runs", () => {
    expect(parseLatex("E = mc^2")).toEqual([
      { t: "run", text: "E=m" },
      { t: "script", base: [{ t: "run", text: "c" }], sub: undefined, sup: [{ t: "run", text: "2" }] },
    ]);
  });

  it("parses a mean with accent, fraction and a sum with limits", () => {
    const nodes = parseLatex("\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i");
    expect(nodes[0]).toEqual({ t: "run", text: "x\u0304=" });
    expect(nodes[1]).toEqual({ t: "frac", num: [{ t: "run", text: "1" }], den: [{ t: "run", text: "n" }] });
    expect(nodes[2]).toMatchObject({
      t: "nary",
      op: "sum",
      sub: [{ t: "run", text: "i=1" }],
      sup: [{ t: "run", text: "n" }],
      body: [{ t: "script", base: [{ t: "run", text: "x" }], sub: [{ t: "run", text: "i" }] }],
    });
  });

  it("parses roots with a degree, Greek letters and \\text", () => {
    expect(parseLatex("\\sqrt[3]{\\alpha}")).toEqual([
      { t: "sqrt", body: [{ t: "run", text: "α" }], degree: [{ t: "run", text: "3" }] },
    ]);
    expect(parseLatex("v = 3 \\text{ m per s}")).toEqual([{ t: "run", text: "v=3 m per s" }]);
  });

  it("keeps unknown commands and unbalanced input as text instead of failing", () => {
    expect(mathText(parseLatex("\\foo{a} + }b^"))).toBe("fooa+b");
    expect(parseLatex("")).toEqual([]);
  });

  it("handles \\left and \\right delimiters", () => {
    expect(mathText(parseLatex("\\left( \\frac{a}{b} \\right)^2"))).toBe("((a)/(b))^2");
  });
});
