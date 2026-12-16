import type { Ledger } from "./schema";
import { ledgerHaystack } from "./serialize";

/**
 * Quote grounding. A finding or citation is only accepted when its quote can
 * be located in the block it points to. Matching ignores differences in
 * whitespace, quote marks and dashes (which models normalize freely) but
 * nothing else, and it returns offsets into the original text so the UI can
 * highlight the passage.
 */

const FOLD: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "−": "-",
  " ": " ",
  " ": " ",
  " ": " ",
};

interface Folded {
  text: string;
  /** map[i] = index in the original string of folded character i. */
  map: number[];
}

function fold(input: string): Folded {
  let text = "";
  const map: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = FOLD[input[i]] ?? input[i];
    if (/\s/.test(ch)) {
      pendingSpace = text.length > 0;
      continue;
    }
    if (pendingSpace) {
      text += " ";
      map.push(i - 1);
      pendingSpace = false;
    }
    text += ch.toLowerCase();
    map.push(i);
  }
  return { text, map };
}

export interface QuoteMatch {
  start: number;
  end: number;
}

/** Find `quote` in `text`. Returns original-text offsets, or null. */
export function findQuote(text: string, quote: string): QuoteMatch | null {
  const needle = fold(quote).text;
  if (needle.length < 8) return null; // too short to be evidence
  const hay = fold(text);
  const at = hay.text.indexOf(needle);
  if (at < 0) return null;
  return { start: hay.map[at], end: hay.map[at + needle.length - 1] + 1 };
}

export type RefKind = "source" | "document" | "event";

export function refKind(ref: string): RefKind | null {
  if (/^s\d+$/.test(ref)) return "source";
  if (/^d\d+$/.test(ref)) return "document";
  if (/^e\d+$/.test(ref)) return "event";
  return null;
}

export interface Locator {
  ref: string;
  quote: string;
}

export interface GroundedLocator extends Locator {
  kind: RefKind;
  start: number;
  end: number;
}

export class QuoteIndex {
  private readonly hay: ReturnType<typeof ledgerHaystack>;

  constructor(ledger: Ledger) {
    this.hay = ledgerHaystack(ledger);
  }

  textOf(ref: string): string | null {
    const kind = refKind(ref);
    if (kind === "source") return this.hay.sources.get(ref) ?? null;
    if (kind === "document") return this.hay.documents.get(ref) ?? null;
    if (kind === "event") return this.hay.events.get(ref) ?? null;
    return null;
  }

  ground(locator: Locator): GroundedLocator | null {
    const kind = refKind(locator.ref);
    const text = this.textOf(locator.ref);
    if (!kind || text === null) return null;
    const match = findQuote(text, locator.quote);
    return match ? { ...locator, kind, ...match } : null;
  }

  /**
   * Like `ground`, but when the quote is not in the block it names, look for
   * it in every history turn and draft chapter and return it under the block
   * that really holds it. Sources are not searched: a wrong source id stays
   * a rejected quote.
   */
  locate(locator: Locator): GroundedLocator | null {
    const direct = this.ground(locator);
    if (direct) return direct;
    for (const [kind, blocks] of [["event", this.hay.events], ["document", this.hay.documents]] as const) {
      for (const [ref, text] of blocks) {
        const match = findQuote(text, locator.quote);
        if (match) return { ...locator, ref, kind, ...match };
      }
    }
    return null;
  }
}
