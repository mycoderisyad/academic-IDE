/**
 * The ledger is the single shared memory of a project: every source, every
 * turn of the discussion, every agent output and the current draft. It is
 * append-only and serialized deterministically, so the large source block at
 * the front stays byte-identical between requests and can be served from
 * Savant's prompt cache.
 */

export type SourceKind = "file" | "link" | "provider";

export interface Source {
  /** Stable id inside a project, e.g. "s001". Also the id used in the prompt. */
  sid: string;
  kind: SourceKind;
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  url: string | null;
  license: string | null;
  /** Container title (journal, book, site). */
  container: string | null;
  text: string;
}

export type EventKind =
  | "user"
  | "assistant"
  | "agent:researcher"
  | "agent:writer"
  | "agent:reviewer"
  | "agent:citation"
  | "patch"
  | "note";

export interface LedgerEvent {
  seq: number;
  kind: EventKind;
  content: string;
  /** ISO timestamp recorded when the event was appended. Never rewritten. */
  at: string;
}

export interface DraftDocument {
  /** Stable id inside a project, e.g. "d01". */
  did: string;
  title: string;
  /** Plain-text rendering of the editor content, with [[cite:sNNN]] markers. */
  text: string;
}

export interface Ledger {
  projectId: string;
  projectTitle: string;
  sources: Source[];
  events: LedgerEvent[];
  documents: DraftDocument[];
}

export type AgentRole = "chat" | "researcher" | "writer" | "reviewer" | "citation";
