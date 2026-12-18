import { describe, expect, it } from "vitest";
import { getTemplate, chapterDoc } from "../templates";
import { drawFigure, figureText, plottedInQuotes, toFigure, readFigure } from "./figure";
import { blocksToNodes, docToText, heading, mergeBlocks, paragraph, text, type Node } from "./tiptap";

const p = (value: string) => paragraph(text(value));
const render = (content: Node[]) => docToText({ type: "doc", content });

describe("figures", () => {
  const chart = toFigure({
    kind: "bar",
    xLabel: "Condition",
    yLabel: "Lapses (count)",
    categories: ["Rested", "24 h awake"],
    series: [{ name: "PVT", values: [2.1, 14] }],
  })!;

  it("reads a chart and refuses what cannot be drawn", () => {
    expect(chart.series[0].values).toEqual([2.1, 14]);
    expect(toFigure({ kind: "none", categories: [], series: [] })).toBeNull();
    // A series must have one value per category.
    expect(toFigure({ kind: "bar", categories: ["a", "b"], series: [{ name: "x", values: [1] }] })).toBeNull();
    expect(toFigure({ kind: "flow", categories: ["Search"], series: [] })).toBeNull();
    expect(toFigure({ kind: "flow", categories: ["Search", "Screen", "Include"], series: [] })?.categories).toHaveLength(3);
  });

  it("accepts a chart only when every plotted value stands in a quoted passage", () => {
    expect(plottedInQuotes(chart, ["lapses rose from 2.1 at baseline to 14.0 after 24 h of wakefulness"])).toBe(true);
    // Rounded to the precision plotted, thousands separators, decimal commas.
    expect(plottedInQuotes({ ...chart, series: [{ name: "", values: [2.1, 1234] }] }, ["a mean of 2.13 and 1,234 trials"])).toBe(true);
    expect(plottedInQuotes({ ...chart, series: [{ name: "", values: [0.42, 14] }] }, ["r = 0,42 pada 14 peserta"])).toBe(true);
    expect(plottedInQuotes(chart, ["lapses rose from 2.1 at baseline"])).toBe(false);
    expect(plottedInQuotes(chart, [])).toBe(false);
  });

  it("draws every kind as SVG and escapes its labels", () => {
    const drawn = drawFigure({ ...chart, categories: ["A & B", "<24 h>"] });
    expect(drawn.svg.startsWith("<svg")).toBe(true);
    expect(drawn.svg).toContain("A &amp; B");
    expect(drawn.svg).not.toContain("<24 h>");
    expect(drawFigure({ ...chart, kind: "line" }).svg).toContain("<polyline");
    const flow = drawFigure(toFigure({ kind: "flow", categories: ["Search", "Screen", "Include"], series: [] })!);
    expect(flow.svg.match(/<rect /g)).toHaveLength(4);
    expect(figureText(chart)).toBe("[Figure, bar chart of Lapses (count) by Condition. PVT: Rested = 2.1, 24 h awake = 14]");
  });

  it("turns a table and a figure of a proposal into editor content", () => {
    const cite = { sid: "s0001", quote: "q", start: 0, end: 1 };
    const nodes = blocksToNodes(
      [
        { type: "table", level: 1, sentences: [{ text: "TABLE I Summary of the studies.", citations: [cite] }], table: { header: ["Study", "n"], rows: [["Lo 2012", "26"]] } },
        { type: "figure", level: 1, sentences: [{ text: "Fig. 1. Lapses by condition.", citations: [] }], figure: chart },
      ],
      undefined,
      () => ({ src: "data:image/png;base64,AAAA", width: 480, height: 300, alt: figureText(chart) }),
    );
    expect(nodes.map((n) => n.type)).toEqual(["paragraph", "table", "image", "paragraph"]);
    expect(nodes[1].content![0].content![0].type).toBe("tableHeader");
    expect(nodes[1].content![1].content![1].content![0].content![0].text).toBe("26");
    // The model reads the table, the picture's description and both captions.
    expect(render(nodes)).toBe(
      ["TABLE I Summary of the studies [[cite:s0001]].", "Study | n", "Lo 2012 | 26", figureText(chart), "Fig. 1. Lapses by condition."].join("\n\n"),
    );
    // Without a picture the figure and its caption are left out.
    expect(blocksToNodes([{ type: "figure", level: 1, sentences: [{ text: "Fig. 1.", citations: [] }], figure: chart }])).toEqual([]);
  });
});

describe("lead-in lines of a template", () => {
  const ieee = getTemplate("ieee");
  const outline = chapterDoc(ieee.chapters[0], ieee).content!;
  const head = (merged: Node[]) => render(merged).split("\n\n").slice(0, 4);

  it("fills Abstract— and Index Terms— when the Writer starts its paragraphs with them", () => {
    const merged = mergeBlocks(
      outline,
      [heading(1, "Limits of Human Focus"), p("Abstract—Sustained attention declines."), p("Index Terms—Fatigue, vigilance."), heading(2, "I. INTRODUCTION"), p("Intro.")],
      1,
      ["Paper Title"],
    )!;
    expect(head(merged)).toEqual(["# Limits of Human Focus", "Abstract—Sustained attention declines.", "Index Terms—Fatigue, vigilance.", "## I. INTRODUCTION"]);
    expect(merged[1].content![0]).toEqual(text("Abstract—", [{ type: "bold" }, { type: "italic" }]));
  });

  it("fills them when the Writer sends the bare label as a block of its own", () => {
    const merged = mergeBlocks(
      outline,
      [heading(1, "Limits of Human Focus"), p("Abstract"), p("Sustained attention declines."), heading(3, "Index Terms"), p("Fatigue, vigilance."), heading(2, "I. INTRODUCTION"), p("Intro.")],
      1,
      ["Paper Title"],
    )!;
    expect(head(merged)).toEqual(["# Limits of Human Focus", "Abstract—Sustained attention declines.", "Index Terms—Fatigue, vigilance.", "## I. INTRODUCTION"]);
  });

  it("leaves ordinary paragraphs that only begin with the same word alone", () => {
    expect(mergeBlocks(outline, [p("Abstract concepts are hard to measure.")], 1)).toBeNull();
  });

  it("puts an abstract above the Keywords line that closes its section", () => {
    const apa = getTemplate("apa");
    const merged = mergeBlocks(chapterDoc(apa.chapters[1], apa).content!, [heading(1, "Abstract"), p("The abstract."), p("Keywords: sleep, attention")], 1)!;
    expect(render(merged)).toBe("# Abstract\n\nThe abstract.\n\nKeywords: sleep, attention");
  });
});

describe("readFigure", () => {
  it("reads a chart written as lines", () => {
    const spec = readFigure("bar\nx: Condition\ny: Digits recalled (of 9)\ncategories: Pink noise | Instrumental | Speech\nMean: 6.2 | 5.8 | 5.3");
    expect(spec).toEqual({ kind: "bar", xLabel: "Condition", yLabel: "Digits recalled (of 9)", categories: ["Pink noise", "Instrumental", "Speech"], series: [{ name: "Mean", values: [6.2, 5.8, 5.3] }] });
  });
  it("reads a flow diagram, one step per line", () => {
    expect(readFigure("flow\n1. Database search\n2. Full text read\n- Findings compared")?.categories).toEqual(["Database search", "Full text read", "Findings compared"]);
  });
  it("reads the same content as JSON and keeps a minus sign", () => {
    expect(readFigure('{"kind":"line","xLabel":"","yLabel":"","categories":["a","b"],"series":[{"name":"s","values":[1,2]}]}')?.kind).toBe("line");
    expect(readFigure("bar\ncategories: A | B\nEffect: d: −0.3 | 0.1")?.series[0]).toEqual({ name: "Effect: d", values: [-0.3, 0.1] });
  });
  it("gives nothing for an empty or unreadable figure", () => {
    expect(readFigure("")).toBeNull();
    expect(readFigure("bar\ncategories: A | B\nMean: 1")).toBeNull();
  });
});
