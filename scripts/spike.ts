/**
 * Task 1 spike: measure what a near-4M-token Savant request really costs.
 *
 *   npx tsx --env-file=.env.local scripts/spike.ts --sizes 200000,1000000,3900000
 *
 * For each size it builds a ledger from the downloaded corpus, sends one
 * request, then repeats it with the same prompt_cache_key. It records real
 * token usage, latency, cache hits and the chars-per-token ratio to
 * bench/results/spike.json. Sizes are estimated tokens (chars / ratio); the
 * ratio is re-calibrated after each step so the last step lands close to the
 * requested number of real tokens.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calibrate, newCalibration, type Calibration } from "../src/lib/ledger/budget";
import type { Ledger, Source } from "../src/lib/ledger/schema";
import { serializeLedger } from "../src/lib/ledger/serialize";
import { complete, SAVANT_MODEL } from "../src/lib/savant/client";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const sizes = arg("sizes", "200000,1000000,3900000").split(",").map(Number);
const corpusDir = arg("corpus", "bench/corpus");
const outPath = arg("out", "bench/results/spike.json");
const effort = arg("effort", "low") as "low" | "high" | "max";
const repeat = arg("repeat", "1") !== "0";

interface ManifestEntry {
  ref: string;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  container: string | null;
  chars: number;
}

const manifest = JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8")) as {
  sources: ManifestEntry[];
};

function buildLedger(targetChars: number): Ledger {
  const sources: Source[] = [];
  let chars = 0;
  for (const [i, entry] of manifest.sources.entries()) {
    if (chars + entry.chars > targetChars) continue;
    const path = join(corpusDir, "fulltext", `${entry.ref}.txt`);
    if (!existsSync(path)) continue;
    sources.push({
      sid: `s${String(i + 1).padStart(4, "0")}`,
      kind: "provider",
      title: entry.title,
      authors: entry.authors,
      year: entry.year,
      doi: entry.doi,
      url: null,
      license: "cc by",
      container: entry.container,
      text: readFileSync(path, "utf8"),
    });
    chars += entry.chars;
  }
  return { projectId: "spike", projectTitle: "Spike", sources, events: [], documents: [] };
}

const TASK =
  "Name the id and title of the LAST source in the sources block, and the id and title of the " +
  "FIRST one. Then state in one sentence a specific numeric finding from the last source, with " +
  "a verbatim quote of at most 25 words. Answer in under 120 words.";

interface Row {
  requestedTokens: number;
  pass: "cold" | "warm";
  sources: number;
  chars: number;
  ok: boolean;
  error?: string;
  errorCode?: string;
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  charsPerToken?: number;
  latencySeconds?: number;
  finishReason?: string | null;
  answer?: string;
}

async function main(): Promise<void> {
  mkdirSync(join(outPath, ".."), { recursive: true });
  // Keep the rows and the calibration of earlier runs, so the sizes can be run one at a time.
  const previous: { rows?: Row[]; calibration?: Calibration } = existsSync(outPath)
    ? JSON.parse(readFileSync(outPath, "utf8"))
    : {};
  const rows: Row[] = (previous.rows ?? []).filter((r) => !sizes.includes(r.requestedTokens));
  let calibration: Calibration = previous.calibration ?? newCalibration();
  const save = () =>
    writeFileSync(
      outPath,
      JSON.stringify({ model: SAVANT_MODEL, effort, at: new Date().toISOString(), calibration, rows }, null, 2) + "\n",
    );

  for (const size of sizes) {
    const ledger = buildLedger(size * calibration.charsPerToken);
    const serialized = serializeLedger(ledger, TASK);
    for (const pass of repeat ? (["cold", "warm"] as const) : (["cold"] as const)) {
      const row: Row = {
        requestedTokens: size,
        pass,
        sources: ledger.sources.length,
        chars: serialized.chars.total,
        ok: false,
      };
      process.stdout.write(`${size} tokens (${ledger.sources.length} sources, ${pass}) ... `);
      try {
        const result = await complete({
          messages: serialized.messages,
          estimatedInputTokens: Math.ceil(serialized.chars.total / calibration.charsPerToken),
          cacheKey: `spike-${size}`,
          effort,
          maxTokens: 20_000,
          metadata: { purpose: "spike", size: String(size), pass },
        });
        const u = result.usage;
        Object.assign(row, {
          ok: true,
          promptTokens: u?.promptTokens,
          cachedTokens: u?.cachedTokens,
          completionTokens: u?.completionTokens,
          reasoningTokens: u?.reasoningTokens,
          charsPerToken: u?.promptTokens ? serialized.chars.total / u.promptTokens : undefined,
          latencySeconds: Math.round(result.latencyMs / 100) / 10,
          finishReason: result.finishReason,
          answer: result.content,
        });
        if (u?.promptTokens && pass === "cold") {
          calibration = calibrate(calibration, serialized.chars.total, u.promptTokens);
        }
        console.log(
          `prompt=${u?.promptTokens} cached=${u?.cachedTokens} out=${u?.completionTokens} ` +
            `${row.latencySeconds}s chars/token=${row.charsPerToken?.toFixed(3)}`,
        );
      } catch (error) {
        const e = error as { message?: string; code?: string; status?: number };
        row.error = `${e.status ?? ""} ${e.message ?? String(error)}`.trim();
        row.errorCode = e.code;
        console.log(`FAILED ${row.error}`);
      }
      rows.push(row);
      save();
      if (!row.ok) break;
    }
  }
  save();
  console.log(`saved ${outPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
