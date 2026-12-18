/**
 * Figures the Writer asks for: a bar chart, a line chart or a flow diagram,
 * described by its data and drawn here as SVG. The same drawing is shown in
 * the proposal and, turned into a PNG by the browser, placed in the document.
 * Shared by the browser and the server; no DOM is needed to draw.
 */

export interface FigureSpec {
  kind: "bar" | "line" | "flow";
  xLabel: string;
  yLabel: string;
  /** Names along the x axis; for a flow diagram, the steps in order. */
  categories: string[];
  /** One entry per line or group of bars, each with one value per category. Empty for a flow diagram. */
  series: { name: string; values: number[] }[];
}

export interface Drawing {
  svg: string;
  width: number;
  height: number;
}

const MAX_CATEGORIES = 24;
const MAX_SERIES = 5;
const MAX_STEPS = 9;

/** Read a figure from model output. Null when it has nothing that can be drawn. */
export function toFigure(raw: unknown): FigureSpec | null {
  const r = (raw ?? {}) as Partial<Record<keyof FigureSpec, unknown>>;
  const kind = r.kind === "bar" || r.kind === "line" || r.kind === "flow" ? r.kind : null;
  if (!kind) return null;
  const words = (value: unknown, max: number) =>
    (Array.isArray(value) ? value : []).map((v) => String(v ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, max);
  const label = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
  if (kind === "flow") {
    const steps = words(r.categories, MAX_STEPS);
    return steps.length >= 2 ? { kind, xLabel: "", yLabel: "", categories: steps, series: [] } : null;
  }
  const categories = words(r.categories, MAX_CATEGORIES);
  const series = (Array.isArray(r.series) ? r.series : [])
    .map((s) => {
      const one = (s ?? {}) as { name?: unknown; values?: unknown };
      return { name: label(one.name), values: (Array.isArray(one.values) ? one.values : []).map(Number).slice(0, categories.length) };
    })
    .filter((s) => s.values.length === categories.length && s.values.every(Number.isFinite))
    .slice(0, MAX_SERIES);
  if (!categories.length || !series.length) return null;
  // A line needs at least two points to be a line.
  if (kind === "line" && categories.length < 2) return null;
  return { kind, xLabel: label(r.xLabel), yLabel: label(r.yLabel), categories, series };
}

/** The lines of a table or figure as the Writer wrote them. Written on one line, the parts are separated by " / ". */
export function dataLines(data: string): string[] {
  const text = data.trim();
  return (/\n/.test(text) ? text.split(/\r?\n/) : text.split(/\s+\/\s+/)).map((l) => l.trim()).filter(Boolean);
}

/**
 * Read a figure the way the Writer writes it down, one item per line:
 *
 *   bar                              flow
 *   x: Time awake (h)                Database search
 *   y: Lapses                        Full text read
 *   categories: 0 | 16 | 24          Findings compared
 *   Mean lapses: 2.1 | 4.8 | 14.0
 *
 * The same content as JSON is read too. Null when nothing can be drawn from it.
 */
export function readFigure(data: string): FigureSpec | null {
  const text = data.trim();
  if (text.startsWith("{")) {
    try {
      return toFigure(JSON.parse(text));
    } catch {
      // not JSON after all: read it as lines
    }
  }
  const lines = dataLines(text);
  const kind = lines[0]?.toLowerCase().match(/\b(bar|line|flow)\b/)?.[1];
  if (!kind) return null;
  const cells = (value: string) => value.split("|").map((c) => c.trim()).filter(Boolean);
  const rest = lines.slice(1);
  if (kind === "flow") {
    return toFigure({ kind, categories: rest.flatMap((l) => cells(l.replace(/^(steps?\s*:|\d+[.)]|[-•*])\s*/i, ""))) });
  }
  let xLabel = "";
  let yLabel = "";
  let categories: string[] = [];
  const series: { name: string; values: number[] }[] = [];
  for (const line of rest) {
    const head = line.match(/^(x|y|categories)\s*:\s*(.*)$/i);
    if (head) {
      const key = head[1].toLowerCase();
      if (key === "x") xLabel = head[2];
      else if (key === "y") yLabel = head[2];
      else categories = cells(head[2]);
      continue;
    }
    // A series: its name, a colon, its values. The name may hold a colon itself.
    const at = line.lastIndexOf(":");
    if (at < 1) continue;
    const values = cells(line.slice(at + 1)).map((v) => Number(v.replace(/[−–]/g, "-").replace(/[^\d.eE+-]/g, "")));
    series.push({ name: line.slice(0, at).trim(), values });
  }
  return toFigure({ kind, xLabel, yLabel, categories, series });
}

/** Numbers written in a passage: "87.5", "1,234", "0,42", "−3". */
function numbersIn(passage: string): number[] {
  const out: number[] = [];
  for (const m of passage.replace(/[−–]/g, "-").matchAll(/-?\d[\d,.]*/g)) {
    const raw = m[0].replace(/[.,]+$/, "");
    const plain = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw) ? raw.replace(/,/g, "") : raw.replace(",", ".");
    const n = Number(plain);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/**
 * True when every plotted value stands in one of the quoted passages, either
 * exactly or as the passage's number rounded to the precision plotted. A
 * minus sign in the source is often a dash, so magnitudes are compared too.
 */
export function plottedInQuotes(spec: FigureSpec, quotes: string[]): boolean {
  if (spec.kind === "flow") return true;
  const known = quotes.flatMap(numbersIn);
  const decimals = (v: number) => (String(v).split(".")[1] ?? "").length;
  const same = (v: number, n: number) => Math.abs(n - v) < 1e-9 || Math.abs(Number(n.toFixed(decimals(v))) - v) < 1e-9;
  return spec.series.every((s) => s.values.every((v) => known.some((n) => same(v, n) || same(Math.abs(v), Math.abs(n)))));
}

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Break a label into at most `lines` lines of about `width` characters. */
function wrap(value: string, width: number, lines: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of value.split(" ")) {
    if (line && (line + " " + word).length > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  if (out.length > lines) {
    const kept = out.slice(0, lines);
    kept[lines - 1] = `${kept[lines - 1].slice(0, Math.max(1, width - 1))}…`;
    return kept;
  }
  return out.map((l) => (l.length > width + 2 ? `${l.slice(0, width)}…` : l));
}

/** Round axis steps: 1, 2 or 5 times a power of ten. */
function axis(min: number, max: number): { lo: number; hi: number; step: number } {
  if (min === max) max = min + 1;
  const rough = (max - min) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? rough;
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

const tidy = (n: number) => String(Number(n.toPrecision(10)));

// Dark to light, so series stay apart in greyscale print as well.
const INK = ["#1f3a5f", "#c2703d", "#7a7f87", "#2f7d6b", "#b9a13c"];
const FONT = 'font-family="Arial, Helvetica, sans-serif"';

function flow(steps: string[]): Drawing {
  const width = 640;
  const box = { w: 420, h: 52, gap: 26 };
  const height = 16 + steps.length * box.h + (steps.length - 1) * box.gap + 16;
  const x = (width - box.w) / 2;
  const parts = steps.map((step, i) => {
    const y = 16 + i * (box.h + box.gap);
    const lines = wrap(step, 48, 2);
    const text = lines
      .map((l, k) => `<text x="${width / 2}" y="${y + box.h / 2 + 5 + (k - (lines.length - 1) / 2) * 18}" text-anchor="middle" font-size="15" ${FONT} fill="#111">${esc(l)}</text>`)
      .join("");
    const arrow =
      i < steps.length - 1
        ? `<line x1="${width / 2}" y1="${y + box.h}" x2="${width / 2}" y2="${y + box.h + box.gap - 7}" stroke="#111" stroke-width="1.5"/><path d="M${width / 2 - 5} ${y + box.h + box.gap - 8} L${width / 2 + 5} ${y + box.h + box.gap - 8} L${width / 2} ${y + box.h + box.gap} Z" fill="#111"/>`
        : "";
    return `<rect x="${x}" y="${y}" width="${box.w}" height="${box.h}" rx="4" fill="#fff" stroke="#111" stroke-width="1.5"/>${text}${arrow}`;
  });
  return { svg: frame(width, height, parts.join("")), width, height };
}

const frame = (width: number, height: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#fff"/>${body}</svg>`;

/** Draw a figure. The size is in CSS pixels; the browser doubles it when it makes the PNG. */
export function drawFigure(spec: FigureSpec): Drawing {
  if (spec.kind === "flow") return flow(spec.categories);
  const width = 640;
  const height = 400;
  const legend = spec.series.length > 1 || Boolean(spec.series[0]?.name);
  const pad = { left: 78, right: 18, top: legend ? 44 : 22, bottom: spec.xLabel ? 86 : 62 };
  const plot = { w: width - pad.left - pad.right, h: height - pad.top - pad.bottom };
  const values = spec.series.flatMap((s) => s.values);
  // Bars start at zero; a line may start near its lowest value.
  const { lo, hi, step } = axis(spec.kind === "bar" ? Math.min(0, ...values) : Math.min(...values), Math.max(spec.kind === "bar" ? 0 : -Infinity, ...values));
  const y = (v: number) => pad.top + plot.h - ((v - lo) / (hi - lo)) * plot.h;
  const band = plot.w / spec.categories.length;
  const parts: string[] = [];

  for (let v = lo; v <= hi + step / 2; v += step) {
    parts.push(
      `<line x1="${pad.left}" y1="${y(v)}" x2="${pad.left + plot.w}" y2="${y(v)}" stroke="${Math.abs(v) < step / 1e6 ? "#111" : "#d9d9d9"}" stroke-width="1"/>`,
      `<text x="${pad.left - 8}" y="${y(v) + 5}" text-anchor="end" font-size="14" ${FONT} fill="#111">${esc(tidy(v))}</text>`,
    );
  }
  parts.push(`<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plot.h}" stroke="#111" stroke-width="1"/>`);
  if (lo >= 0) parts.push(`<line x1="${pad.left}" y1="${pad.top + plot.h}" x2="${pad.left + plot.w}" y2="${pad.top + plot.h}" stroke="#111" stroke-width="1"/>`);

  const chars = Math.max(4, Math.floor(band / 7.6));
  spec.categories.forEach((name, i) => {
    wrap(name, chars, 2).forEach((line, k) =>
      parts.push(`<text x="${pad.left + band * (i + 0.5)}" y="${pad.top + plot.h + 20 + k * 16}" text-anchor="middle" font-size="14" ${FONT} fill="#111">${esc(line)}</text>`),
    );
  });

  const labelled = values.length <= 14;
  if (spec.kind === "bar") {
    const group = band * 0.72;
    const w = group / spec.series.length;
    spec.series.forEach((s, k) =>
      s.values.forEach((v, i) => {
        const x = pad.left + band * i + (band - group) / 2 + w * k;
        const top = Math.min(y(v), y(0));
        parts.push(`<rect x="${x + 1}" y="${top}" width="${Math.max(1, w - 2)}" height="${Math.abs(y(v) - y(0))}" fill="${INK[k % INK.length]}"/>`);
        if (labelled) parts.push(`<text x="${x + w / 2}" y="${v >= 0 ? top - 4 : top + Math.abs(y(v) - y(0)) + 13}" text-anchor="middle" font-size="13" ${FONT} fill="#111">${esc(tidy(v))}</text>`);
      }),
    );
  } else {
    spec.series.forEach((s, k) => {
      const points = s.values.map((v, i) => [pad.left + band * (i + 0.5), y(v)] as const);
      parts.push(`<polyline points="${points.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${INK[k % INK.length]}" stroke-width="2"/>`);
      points.forEach(([px, py], i) => {
        parts.push(`<circle cx="${px}" cy="${py}" r="3.5" fill="${INK[k % INK.length]}"/>`);
        if (labelled) parts.push(`<text x="${px}" y="${py - 8}" text-anchor="middle" font-size="13" ${FONT} fill="#111">${esc(tidy(s.values[i]))}</text>`);
      });
    });
  }

  if (legend) {
    let x = pad.left;
    spec.series.forEach((s, k) => {
      const name = s.name || `Series ${k + 1}`;
      parts.push(`<rect x="${x}" y="12" width="13" height="13" fill="${INK[k % INK.length]}"/>`, `<text x="${x + 19}" y="23.5" font-size="14" ${FONT} fill="#111">${esc(name)}</text>`);
      x += 19 + name.length * 7.8 + 20;
    });
  }
  if (spec.xLabel) parts.push(`<text x="${pad.left + plot.w / 2}" y="${height - 12}" text-anchor="middle" font-size="15" ${FONT} fill="#111">${esc(spec.xLabel)}</text>`);
  if (spec.yLabel) {
    parts.push(`<text transform="translate(18 ${pad.top + plot.h / 2}) rotate(-90)" text-anchor="middle" font-size="15" ${FONT} fill="#111">${esc(spec.yLabel)}</text>`);
  }
  return { svg: frame(width, height, parts.join("")), width, height };
}

/** What the model reads in the history for a figure it proposed. */
export function figureText(spec: FigureSpec): string {
  if (spec.kind === "flow") return `[Figure, flow diagram: ${spec.categories.join(" → ")}]`;
  const rows = spec.series.map((s) => `${s.name || "values"}: ${s.values.map((v, i) => `${spec.categories[i]} = ${tidy(v)}`).join(", ")}`);
  return `[Figure, ${spec.kind} chart${spec.yLabel ? ` of ${spec.yLabel}` : ""}${spec.xLabel ? ` by ${spec.xLabel}` : ""}. ${rows.join("; ")}]`;
}
