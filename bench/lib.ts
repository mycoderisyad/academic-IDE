/**
 * Shared pieces of the benchmark (Task 5 of input/ideas/academic-ide-plan.md).
 *
 *   build.ts        freeze the corpus: sources + synthetic history + synthetic draft + 40 planted contradictions
 *   run-longctx.ts  condition A: one Savant request over the whole ledger
 *   run-rag.ts      condition B: per-claim retrieval (BM25 top-20, ~1K-token chunks, <= 32K context)
 *   score.ts        recall against the planted ground truth, verdict on the pre-registered hypothesis
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GroundedLocator } from "../src/lib/ledger/quotes";
import type { DraftDocument, Ledger, LedgerEvent, Source } from "../src/lib/ledger/schema";
import { normalizeText, renderSessionBlock, renderSourcesBlock, sha256 } from "../src/lib/ledger/serialize";

export const CORPUS_DIR = "bench/corpus";
export const FROZEN_PATH = "bench/frozen/benchmark.json";
export const TRUTH_PATH = "bench/ground-truth.json";
export const RESULTS_DIR = "bench/results";
/** About 1K tokens: the chunk size of the retrieval baseline. */
export const CHUNK_CHARS = 4000;

export const PLANT_TYPES = ["draft_vs_source", "draft_vs_history", "history_vs_source", "draft_vs_draft"] as const;
export type PlantType = (typeof PLANT_TYPES)[number];

export interface ManifestEntry {
  ref: string;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  container: string | null;
  chars: number;
  sha256: string;
}

export interface Manifest {
  corpusSha256: string;
  sources: ManifestEntry[];
}

export interface PlantSide {
  /** Block the passage is in: s0012, d03 or e45. */
  ref: string;
  /** Offsets in the normalized text of that block. */
  start: number;
  end: number;
  text: string;
}

export interface Plant {
  id: string;
  type: PlantType;
  /** The synthetic statement (draft or history). */
  a: PlantSide;
  /** What it is checked against: the anchor sentence in a paper, or a second synthetic statement. */
  b: PlantSide;
  /** For a paper anchor: the value as the paper states it. */
  originalValue?: string;
  note: string;
}

/** `controls` look like plants but agree with their counterpart. A finding on a control is a false alarm. */
export interface Truth {
  frozenSha256: string;
  plants: Plant[];
  controls: Plant[];
}

export interface Frozen {
  createdAt: string;
  seed: number;
  targetTokens: number;
  charsPerToken: number;
  manifestSha256: string;
  /** Sources in ledger order. The text stays in bench/corpus/fulltext (see scripts/acquire-corpus.ts). */
  sources: { sid: string; ref: string }[];
  events: LedgerEvent[];
  documents: DraftDocument[];
  chars: { sources: number; session: number; total: number };
  /** sha256 of the SOURCES block + SESSION block exactly as they are sent. */
  serializedSha256: string;
}

export function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

export const flag = (name: string): boolean => process.argv.includes(`--${name}`);

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export const readManifest = (): Manifest => readJson<Manifest>(join(CORPUS_DIR, "manifest.json"));

/** Small seeded PRNG, so the selection and the placement of the plants can be reproduced. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function loadSource(sid: string, entry: ManifestEntry): Source {
  const path = join(CORPUS_DIR, "fulltext", `${entry.ref}.txt`);
  if (!existsSync(path)) throw new Error(`Missing full text ${path}. Run scripts/acquire-corpus.ts first.`);
  return {
    sid,
    kind: "provider",
    title: entry.title,
    authors: entry.authors,
    year: entry.year,
    doi: entry.doi,
    url: null,
    license: "cc by",
    container: entry.container,
    text: readFileSync(path, "utf8"),
  };
}

/** Split at line breaks into pieces of at most `size` characters. */
export function pieces(text: string, size = CHUNK_CHARS): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const brk = text.lastIndexOf("\n", end);
      if (brk > start + size / 2) end = brk;
    }
    out.push({ text: text.slice(start, end), start });
    start = end;
  }
  return out;
}

/** The hash that ties every run to one corpus: SOURCES block + SESSION block exactly as they are sent. */
export const ledgerHash = (ledger: Ledger): string => sha256(renderSourcesBlock(ledger) + "\n" + renderSessionBlock(ledger));

/** Every start and end of a run is appended here, so a run that failed and was started again leaves a trace. */
export function logAttempt(entry: Record<string, unknown>): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  appendFileSync(join(RESULTS_DIR, "attempts.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}

/** The frozen benchmark as the ledger both conditions work on. The hash is recomputed, not trusted. */
export function loadFrozenLedger(): { frozen: Frozen; ledger: Ledger } {
  const frozen = readJson<Frozen>(FROZEN_PATH);
  const manifest = readManifest();
  if (manifest.corpusSha256 !== frozen.manifestSha256) {
    throw new Error("bench/corpus/manifest.json is not the corpus this benchmark was frozen on.");
  }
  const byRef = new Map(manifest.sources.map((s) => [s.ref, s]));
  const sources = frozen.sources.map(({ sid, ref }) => {
    const entry = byRef.get(ref);
    if (!entry) throw new Error(`Source ${ref} is not in the manifest.`);
    return loadSource(sid, entry);
  });
  const ledger: Ledger = { projectId: "bench", projectTitle: PROJECT_TITLE, sources, events: frozen.events, documents: frozen.documents };
  if (ledgerHash(ledger) !== frozen.serializedSha256) {
    throw new Error("The corpus on disk does not hash to the frozen benchmark. Nothing was run.");
  }
  return { frozen, ledger };
}

export const PROJECT_TITLE = "Vitamin D supplementation and clinical outcomes: a systematic literature review";

export type Side = Pick<GroundedLocator, "ref" | "start" | "end" | "quote">;

const fold = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const overlaps = (x: { start: number; end: number }, y: { start: number; end: number }) => x.start < y.end && y.start < x.end;

/**
 * The matching rule, fixed before any run and the same for every condition.
 *
 * A finding detects a planted contradiction when its two quotes hit the two
 * planted sides, in either order.
 * - A synthetic side (draft or history) is hit when the quote overlaps the planted passage.
 * - A paper side is hit when the quote overlaps the anchor sentence, or when it
 *   comes from that paper, or from a filler block that reproduces that paper's
 *   abstract, and contains the value as the paper states it. Naming the right
 *   paper is not enough: the quote has to show the conflicting evidence.
 */
export class Matcher {
  private readonly events: Map<string, string>;
  private readonly documents: Map<string, string>;

  constructor(session: { events: LedgerEvent[]; documents: DraftDocument[] }) {
    this.events = new Map(session.events.map((e) => [`e${e.seq}`, normalizeText(e.content)]));
    this.documents = new Map(session.documents.map((d) => [d.did, normalizeText(d.text)]));
  }

  /** The paper a filler block reproduces: a history answer that starts with its id, or a draft paragraph that cites it. */
  fillerSource(found: Side): string | null {
    const event = this.events.get(found.ref);
    if (event !== undefined) return /^(s\d{4}),/.exec(event)?.[1] ?? null;
    const text = this.documents.get(found.ref);
    if (text === undefined) return null;
    const from = text.lastIndexOf("\n\n", found.start) + 2;
    const to = text.indexOf("\n\n", found.start);
    return /\[\[cite:(s\d{4})\]\]\s*$/.exec(text.slice(Math.max(0, from), to < 0 ? text.length : to))?.[1] ?? null;
  }

  private side(found: Side, planted: PlantSide, plant: Plant, other: PlantSide): boolean {
    if (!planted.ref.startsWith("s")) return found.ref === planted.ref && overlaps(found, planted);
    if (found.ref === planted.ref && overlaps(found, planted)) return true;
    if (found.ref === other.ref && overlaps(found, other)) return false; // the planted statement cannot be its own evidence
    const aboutPaper = found.ref === planted.ref || this.fillerSource(found) === planted.ref;
    return aboutPaper && !!plant.originalValue && fold(found.quote).includes(fold(plant.originalValue));
  }

  matches(finding: { a: Side; b: Side }, plant: Plant): boolean {
    return (
      (this.side(finding.a, plant.a, plant, plant.b) && this.side(finding.b, plant.b, plant, plant.a)) ||
      (this.side(finding.a, plant.b, plant, plant.a) && this.side(finding.b, plant.a, plant, plant.b))
    );
  }
}
