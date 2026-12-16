import type { ProjectState } from "@/lib/project";

export type { ProjectState };
export type DocumentState = ProjectState["documents"][number];
export type SourceMeta = ProjectState["sources"][number];
export type FindingState = ProjectState["findings"][number];

export interface PageSetup {
  size: "A4" | "Letter" | "Legal";
  orientation: "portrait" | "landscape";
  /** Margins in centimetres. */
  margin: number;
}

export const DEFAULT_PAGE_SETUP: PageSetup = { size: "A4", orientation: "portrait", margin: 2.54 };

/** Paper sizes in millimetres (portrait). */
export const PAPER_MM: Record<PageSetup["size"], [number, number]> = {
  A4: [210, 297],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
};

export function parsePageSetup(raw: string | undefined): PageSetup {
  try {
    return { ...DEFAULT_PAGE_SETUP, ...(JSON.parse(raw || "{}") as Partial<PageSetup>) };
  } catch {
    return DEFAULT_PAGE_SETUP;
  }
}

/** A tab in the centre area. */
export type Tab =
  /** The whole document, scrolled to a chapter and optionally to one of its headings (by index). */
  | { kind: "doc"; did: string; heading?: number | null }
  | { kind: "source"; sid: string; highlight?: { start: number; end: number } }
  /** The reference list at the end of the document, optionally at the entry of one source. */
  | { kind: "references"; sid?: string }
  | { kind: "findings" };

export const tabKey = (tab: Tab) =>
  tab.kind === "doc" || tab.kind === "references" ? "doc" : tab.kind === "source" ? `src:${tab.sid}` : tab.kind;

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

/** "Luo 2009" style short name for lists and tabs. */
export function shortSource(s: { authors: string[]; year: number | null; title: string }): string {
  const first = s.authors[0]?.split(",")[0]?.trim();
  if (!first) return s.title;
  return `${first}${s.authors.length > 1 ? " et al." : ""}${s.year ? ` ${s.year}` : ""}`;
}
