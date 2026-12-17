import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AgentRole, DraftDocument, EventKind, Ledger, LedgerEvent, Source, SourceKind } from "./ledger/schema";

/**
 * Local-first storage. The whole project state lives in one SQLite file, so a
 * finished document can be reopened and questioned without re-uploading
 * anything: the ledger is rebuilt from these tables on every request.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT 'blank',
  citation_style TEXT NOT NULL DEFAULT 'apa',
  page_setup TEXT NOT NULL DEFAULT '{}',
  chars_per_token REAL,
  calibration_samples INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS source (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  sid TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '[]',
  year INTEGER,
  doi TEXT,
  url TEXT,
  license TEXT,
  container TEXT,
  text TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, sid)
);
CREATE TABLE IF NOT EXISTS event (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL,
  PRIMARY KEY (project_id, seq)
);
CREATE TABLE IF NOT EXISTS document (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  did TEXT NOT NULL,
  ord INTEGER NOT NULL,
  title TEXT NOT NULL,
  content_json TEXT NOT NULL DEFAULT '{}',
  content_text TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, did)
);
CREATE TABLE IF NOT EXISTS finding (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
`;

let shared: DatabaseSync | null = null;

export function openDb(path = process.env.ACADEMIC_IDE_DB ?? "data/academic-ide.db"): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path === ":memory:" ? path : resolve(path));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  // Added after the first version of the schema; older database files get the column here.
  try {
    db.exec("ALTER TABLE document ADD COLUMN numbering TEXT NOT NULL DEFAULT 'arabic'");
  } catch {
    // column already exists
  }
  try {
    db.exec("ALTER TABLE event ADD COLUMN session INTEGER NOT NULL DEFAULT 1");
  } catch {
    // column already exists
  }
  return db;
}

export function getDb(): DatabaseSync {
  // Survive dev-server module reloads with one connection per process.
  const g = globalThis as { __academicIdeDb?: DatabaseSync };
  shared ??= g.__academicIdeDb ??= openDb();
  return shared;
}

const nowIso = () => new Date().toISOString();

export interface ProjectRow {
  id: string;
  title: string;
  template: string;
  citation_style: string;
  page_setup: string;
  chars_per_token: number | null;
  calibration_samples: number;
  created_at: string;
}

export function createProject(db: DatabaseSync, id: string, title: string, template = "blank"): ProjectRow {
  db.prepare("INSERT INTO project (id, title, template, created_at) VALUES (?, ?, ?, ?)").run(
    id,
    title,
    template,
    nowIso(),
  );
  return getProject(db, id)!;
}

export function getProject(db: DatabaseSync, id: string): ProjectRow | null {
  return (db.prepare("SELECT * FROM project WHERE id = ?").get(id) as unknown as ProjectRow) ?? null;
}

export function listProjects(db: DatabaseSync): ProjectRow[] {
  return db.prepare("SELECT * FROM project ORDER BY created_at DESC").all() as unknown as ProjectRow[];
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export type NewSource = Omit<Source, "sid">;

/** Sources are immutable once added: they get the next id and are never edited in place. */
export function addSource(db: DatabaseSync, projectId: string, source: NewSource, sha: string): Source {
  // Highest id + 1, so ids are never reused after a source is removed.
  const row = db
    .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(sid, 2) AS INTEGER)), 0) AS n FROM source WHERE project_id = ?")
    .get(projectId) as { n: number };
  const sid = `s${pad(Number(row.n) + 1, 4)}`;
  db.prepare(
    `INSERT INTO source (project_id, sid, kind, title, authors, year, doi, url, license, container, text, sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    projectId,
    sid,
    source.kind,
    source.title,
    JSON.stringify(source.authors),
    source.year,
    source.doi,
    source.url,
    source.license,
    source.container,
    source.text,
    sha,
    nowIso(),
  );
  return { ...source, sid };
}

export function appendEvent(
  db: DatabaseSync,
  projectId: string,
  kind: EventKind,
  content: string,
  meta: Record<string, unknown> = {},
  /** Chat session the event is shown under. Defaults to the latest one. Sessions only group the view: the ledger keeps every event. */
  session?: number,
): LedgerEvent {
  const row = db
    .prepare("SELECT COALESCE(MAX(seq), 0) AS n, COALESCE(MAX(session), 1) AS s FROM event WHERE project_id = ?")
    .get(projectId) as { n: number; s: number };
  const event: LedgerEvent = { seq: Number(row.n) + 1, kind, content, at: nowIso() };
  const inSession = Number.isInteger(session) && (session as number) > 0 ? (session as number) : Number(row.s);
  db.prepare("INSERT INTO event (project_id, seq, kind, content, meta, at, session) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    projectId,
    event.seq,
    kind,
    content,
    JSON.stringify(meta),
    event.at,
    inSession,
  );
  return event;
}

const KIND_ROLE: Partial<Record<EventKind, AgentRole>> = {
  assistant: "chat",
  "agent:researcher": "researcher",
  "agent:writer": "writer",
  "agent:citation": "citation",
  "agent:reviewer": "reviewer",
};

/** An event as the agent panel shows it: with the agent it belongs to and its chat session. */
export interface TimelineEvent extends LedgerEvent {
  role: AgentRole;
  session: number;
}

export function listTimeline(db: DatabaseSync, projectId: string): TimelineEvent[] {
  const rows = db
    .prepare("SELECT seq, kind, content, at, meta, session FROM event WHERE project_id = ? ORDER BY seq")
    .all(projectId) as unknown as { seq: number; kind: string; content: string; at: string; meta: string; session: number }[];
  return rows.map((e) => {
    const kind = e.kind as EventKind;
    let asked: unknown;
    try {
      asked = (JSON.parse(e.meta) as { role?: unknown }).role;
    } catch {
      asked = undefined;
    }
    const role = KIND_ROLE[kind] ?? (typeof asked === "string" && asked in ROLE_SET ? (asked as AgentRole) : "chat");
    return { seq: Number(e.seq), kind, content: e.content, at: e.at, role, session: Number(e.session) };
  });
}

const ROLE_SET: Record<AgentRole, true> = { chat: true, researcher: true, writer: true, reviewer: true, citation: true };

export function upsertDocument(
  db: DatabaseSync,
  projectId: string,
  doc: { did?: string; title: string; contentJson: unknown; contentText: string; ord?: number; numbering?: PageNumbering },
): string {
  let did = doc.did;
  if (!did) {
    const row = db
      .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(did, 2) AS INTEGER)), 0) AS n FROM document WHERE project_id = ?")
      .get(projectId) as { n: number };
    did = `d${pad(Number(row.n) + 1, 2)}`;
  }
  const ord =
    doc.ord ??
    Number(
      (
        db.prepare("SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM document WHERE project_id = ? AND did != ?").get(
          projectId,
          did,
        ) as { n: number }
      ).n,
    );
  db.prepare(
    `INSERT INTO document (project_id, did, ord, title, content_json, content_text, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, did) DO UPDATE SET
       title = excluded.title, content_json = excluded.content_json,
       content_text = excluded.content_text, updated_at = excluded.updated_at`,
  ).run(projectId, did, ord, doc.title, JSON.stringify(doc.contentJson), doc.contentText, nowIso());
  if (doc.numbering) setDocumentNumbering(db, projectId, did, doc.numbering);
  return did;
}

interface SourceRow {
  sid: string;
  kind: string;
  title: string;
  authors: string;
  year: number | null;
  doi: string | null;
  url: string | null;
  license: string | null;
  container: string | null;
  text: string;
}

export function loadSources(db: DatabaseSync, projectId: string, withText = true): Source[] {
  const cols = withText ? "*" : "sid, kind, title, authors, year, doi, url, license, container, '' AS text";
  const rows = db
    .prepare(`SELECT ${cols} FROM source WHERE project_id = ? ORDER BY sid`)
    .all(projectId) as unknown as SourceRow[];
  return rows.map((r) => ({
    sid: r.sid,
    kind: r.kind as SourceKind,
    title: r.title,
    authors: JSON.parse(r.authors) as string[],
    year: r.year === null ? null : Number(r.year),
    doi: r.doi,
    url: r.url,
    license: r.license,
    container: r.container,
    text: r.text,
  }));
}

export function loadLedger(db: DatabaseSync, projectId: string): Ledger {
  const project = getProject(db, projectId);
  if (!project) throw new Error(`Unknown project: ${projectId}`);
  const events = (
    db.prepare("SELECT seq, kind, content, at FROM event WHERE project_id = ? ORDER BY seq").all(projectId) as unknown as {
      seq: number;
      kind: string;
      content: string;
      at: string;
    }[]
  ).map((e) => ({ seq: Number(e.seq), kind: e.kind as EventKind, content: e.content, at: e.at }));
  const documents = (
    db
      .prepare("SELECT did, title, content_text FROM document WHERE project_id = ? ORDER BY ord, did")
      .all(projectId) as unknown as { did: string; title: string; content_text: string }[]
  ).map<DraftDocument>((d) => ({ did: d.did, title: d.title, text: d.content_text }));
  return {
    projectId,
    projectTitle: project.title,
    sources: loadSources(db, projectId),
    events,
    documents,
  };
}

/** How pages of a chapter are numbered: not at all, i ii iii, or 1 2 3. */
export type PageNumbering = "none" | "roman" | "arabic";

export function setDocumentNumbering(db: DatabaseSync, projectId: string, did: string, numbering: PageNumbering): void {
  db.prepare("UPDATE document SET numbering = ? WHERE project_id = ? AND did = ?").run(numbering, projectId, did);
}

export interface DocumentRow {
  did: string;
  numbering: PageNumbering;
  ord: number;
  title: string;
  contentJson: unknown;
  contentText: string;
}

export function listDocuments(db: DatabaseSync, projectId: string): DocumentRow[] {
  const rows = db
    .prepare("SELECT did, ord, title, numbering, content_json, content_text FROM document WHERE project_id = ? ORDER BY ord, did")
    .all(projectId) as unknown as {
    did: string;
    ord: number;
    title: string;
    numbering: string;
    content_json: string;
    content_text: string;
  }[];
  return rows.map((r) => ({
    did: r.did,
    ord: Number(r.ord),
    title: r.title,
    numbering: (["none", "roman", "arabic"].includes(r.numbering) ? r.numbering : "arabic") as PageNumbering,
    contentJson: JSON.parse(r.content_json),
    contentText: r.content_text,
  }));
}

export function getSource(db: DatabaseSync, projectId: string, sid: string): Source | null {
  return loadSources(db, projectId).find((s) => s.sid === sid) ?? null;
}

export function listEvents(db: DatabaseSync, projectId: string): LedgerEvent[] {
  return loadLedger(db, projectId).events;
}

export function saveFindings(db: DatabaseSync, projectId: string, runId: string, findings: { id: string }[]): void {
  db.prepare("DELETE FROM finding WHERE project_id = ?").run(projectId);
  const insert = db.prepare(
    "INSERT INTO finding (project_id, id, run_id, payload, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (const f of findings) insert.run(projectId, f.id, runId, JSON.stringify(f), nowIso());
}

export function loadFindings<T>(db: DatabaseSync, projectId: string): T[] {
  const rows = db
    .prepare("SELECT payload FROM finding WHERE project_id = ? ORDER BY rowid")
    .all(projectId) as unknown as { payload: string }[];
  return rows.map((r) => JSON.parse(r.payload) as T);
}

export function updateProject(
  db: DatabaseSync,
  projectId: string,
  patch: Partial<Pick<ProjectRow, "title" | "template" | "citation_style" | "page_setup">>,
): void {
  for (const [key, value] of Object.entries(patch)) {
    if (!["title", "template", "citation_style", "page_setup"].includes(key)) continue;
    db.prepare(`UPDATE project SET ${key} = ? WHERE id = ?`).run(value as string, projectId);
  }
}

export function saveCalibration(db: DatabaseSync, projectId: string, charsPerToken: number, samples: number): void {
  db.prepare("UPDATE project SET chars_per_token = ?, calibration_samples = ? WHERE id = ?").run(
    charsPerToken,
    samples,
    projectId,
  );
}

export function renameDocument(db: DatabaseSync, projectId: string, did: string, title: string): void {
  db.prepare("UPDATE document SET title = ?, updated_at = ? WHERE project_id = ? AND did = ?").run(
    title,
    nowIso(),
    projectId,
    did,
  );
}

export function deleteDocument(db: DatabaseSync, projectId: string, did: string): void {
  db.prepare("DELETE FROM document WHERE project_id = ? AND did = ?").run(projectId, did);
}

export function deleteSource(db: DatabaseSync, projectId: string, sid: string): void {
  db.prepare("DELETE FROM source WHERE project_id = ? AND sid = ?").run(projectId, sid);
}

/** Bibliographic fields can be corrected; the text of a source never changes. */
export function updateSourceMeta(
  db: DatabaseSync,
  projectId: string,
  sid: string,
  meta: Pick<Source, "title" | "authors" | "year" | "doi" | "url" | "container">,
): void {
  db.prepare(
    "UPDATE source SET title = ?, authors = ?, year = ?, doi = ?, url = ?, container = ? WHERE project_id = ? AND sid = ?",
  ).run(meta.title, JSON.stringify(meta.authors), meta.year, meta.doi, meta.url, meta.container, projectId, sid);
}

export function deleteProject(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM project WHERE id = ?").run(projectId);
}
