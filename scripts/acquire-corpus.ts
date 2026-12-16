/**
 * Build the benchmark corpus: CC BY open-access papers from Europe PMC.
 *
 *   npx tsx scripts/acquire-corpus.ts --query '"vitamin D" AND supplementation' --target-chars 14400000
 *
 * Full text is written to bench/corpus/fulltext/ (git-ignored). Only the
 * manifest (ids, licence, hashes) is committed, so anyone can rebuild the
 * exact corpus and verify it byte for byte.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { normalizeText, sha256 } from "../src/lib/ledger/serialize";
import { europePmc } from "../src/lib/sources/europepmc";
import type { SourceCandidate } from "../src/lib/sources/types";

interface ManifestEntry {
  ref: string;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  url: string | null;
  license: string | null;
  container: string | null;
  chars: number;
  sha256: string;
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const query = arg("query", '"vitamin D" AND supplementation');
const targetChars = Number(arg("target-chars", "14400000"));
const minChars = Number(arg("min-chars", "15000"));
const maxChars = Number(arg("max-chars", "120000"));
const concurrency = Number(arg("concurrency", "4"));
const outDir = arg("out", "bench/corpus");
const textDir = join(outDir, "fulltext");
const manifestPath = join(outDir, "manifest.json");

mkdirSync(textDir, { recursive: true });

const entries: ManifestEntry[] = existsSync(manifestPath)
  ? (JSON.parse(readFileSync(manifestPath, "utf8")).sources as ManifestEntry[])
  : [];
const seen = new Set(entries.map((e) => e.ref));
let total = entries.reduce((n, e) => n + e.chars, 0);
let skipped = 0;

async function take(candidate: SourceCandidate): Promise<void> {
  if (seen.has(candidate.ref) || total >= targetChars) return;
  seen.add(candidate.ref);
  if (candidate.license !== "cc by") {
    skipped += 1;
    return;
  }
  const source = await europePmc.fetch(candidate).catch(() => null);
  const text = source ? normalizeText(source.text) : "";
  if (!source || text.length < minChars || text.length > maxChars || total >= targetChars) {
    skipped += 1;
    return;
  }
  writeFileSync(join(textDir, `${candidate.ref}.txt`), text, "utf8");
  entries.push({
    ref: candidate.ref,
    title: source.title,
    authors: source.authors,
    year: source.year,
    doi: source.doi,
    url: source.url,
    license: source.license,
    container: source.container,
    chars: text.length,
    sha256: sha256(text),
  });
  total += text.length;
}

function save(): void {
  entries.sort((a, b) => a.ref.localeCompare(b.ref));
  const manifest = {
    provider: "europepmc",
    query,
    filter: 'OPEN_ACCESS:y AND LICENSE:"cc by" AND HAS_FT:y AND SRC:MED',
    createdAt: new Date().toISOString(),
    count: entries.length,
    chars: total,
    corpusSha256: sha256(entries.map((e) => `${e.ref}:${e.sha256}`).join("\n")),
    sources: entries,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

async function main(): Promise<void> {
let cursor: string | null = "*";
let page = 0;
while (cursor && total < targetChars) {
  const result = await europePmc.search(query, { cursor, pageSize: 100 });
  page += 1;
  const queue = [...result.candidates];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let c = queue.shift(); c; c = queue.shift()) await take(c);
    }),
  );
  save();
  console.log(
    `page ${page}: ${entries.length} sources, ${(total / 1e6).toFixed(2)}M / ${(targetChars / 1e6).toFixed(2)}M chars, ${skipped} skipped (of ${result.total} hits)`,
  );
  cursor = result.next;
}
save();
console.log(`done: ${entries.length} sources, ${total} chars -> ${manifestPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
