import { createClient, type Client, type InValue, type ResultSet } from "@libsql/client";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CitationAttrs, DraftBlock } from "./doc/tiptap";
import type { AgentRole, DraftDocument, EventKind, Ledger, LedgerEvent, Source, SourceKind } from "./ledger/schema";

/**
 * Storage. Locally the whole project state lives in one SQLite file; when
 * `TURSO_DATABASE_URL` is set (a deployment) the same tables live in a Turso
 * database, reached through the same libSQL client. Either way a finished
 * document can be reopened and questioned without re-uploading anything: the
 * ledger is rebuilt from these tables on every request.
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
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attempt (
  bucket TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attempt_bucket ON attempt (bucket, at);
`;

/** The database handle every function here takes. */
export type Db = Client;

const isRemote = (target: string) => /^(libsql|https?|wss?):/.test(target);

/**
 * Open a database and make sure the tables exist. `target` is a Turso URL
 * (`libsql://...`), a file path, or `:memory:`.
 */
export async function openDb(
  target = process.env.TURSO_DATABASE_URL || process.env.ACADEMIC_IDE_DB || "data/academic-ide.db",
): Promise<Db> {
  let db: Db;
  if (isRemote(target)) {
    db = createClient({ url: target, authToken: process.env.TURSO_AUTH_TOKEN });
  } else if (target === ":memory:") {
    db = createClient({ url: ":memory:" });
  } else {
    const file = resolve(target.replace(/^file:/, ""));
    mkdirSync(dirname(file), { recursive: true });
    db = createClient({ url: `file:${file.replace(/\\/g, "/")}` });
    await db.execute("PRAGMA journal_mode = WAL");
  }
  await db.executeMultiple(SCHEMA);
  // Added after the first version of the schema; older databases get the columns here.
  for (const alter of [
    "ALTER TABLE document ADD COLUMN numbering TEXT NOT NULL DEFAULT 'arabic'",
    "ALTER TABLE event ADD COLUMN session INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE project ADD COLUMN owner_id TEXT",
    "CREATE INDEX IF NOT EXISTS project_owner ON project (owner_id)",
  ]) {
    try {
      await db.execute(alter);
    } catch {
      // column already exists
    }
  }
  return db;
}

export function getDb(): Promise<Db> {
  // One connection per process; survives dev-server module reloads.
  const g = globalThis as { __academicIdeDb?: Promise<Db> };
  if (!g.__academicIdeDb) {
    const opening = openDb();
    g.__academicIdeDb = opening;
    // A failed open (database unreachable) is retried on the next request.
    opening.catch(() => {
      if (g.__academicIdeDb === opening) g.__academicIdeDb = undefined;
    });
  }
  return g.__academicIdeDb;
}

/** Rows as plain objects keyed by column name. */
function rowsOf<T>(result: ResultSet): T[] {
  return result.rows.map((row) => ({ ...row }) as T);
}

async function all<T>(db: Db, sql: string, ...args: InValue[]): Promise<T[]> {
  return rowsOf<T>(await db.execute({ sql, args }));
}

async function run(db: Db, sql: string, ...args: InValue[]): Promise<void> {
  await db.execute({ sql, args });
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
  /** The account the project belongs to. Null only for projects made before accounts existed. */
  owner_id: string | null;
}

export async function createProject(
  db: Db,
  id: string,
  title: string,
  template = "blank",
  ownerId: string | null = null,
): Promise<ProjectRow> {
  await run(
    db,
    "INSERT INTO project (id, title, template, created_at, owner_id) VALUES (?, ?, ?, ?, ?)",
    id,
    title,
    template,
    nowIso(),
    ownerId,
  );
  return (await getProject(db, id))!;
}

export async function getProject(db: Db, id: string): Promise<ProjectRow | null> {
  return (await all<ProjectRow>(db, "SELECT * FROM project WHERE id = ?", id))[0] ?? null;
}

/** The projects of one account. */
export function listProjects(db: Db, ownerId: string): Promise<ProjectRow[]> {
  return all<ProjectRow>(db, "SELECT * FROM project WHERE owner_id = ? ORDER BY created_at DESC", ownerId);
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: string;
}

/** Null when the email already has an account. */
export async function createUser(db: Db, id: string, email: string, passwordHash: string): Promise<UserRow | null> {
  const [row] = await all<UserRow>(
    db,
    "INSERT INTO user (id, email, password_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO NOTHING RETURNING *",
    id,
    email,
    passwordHash,
    nowIso(),
  );
  if (!row) return null;
  // Projects made before accounts existed go to the first account, so nothing is orphaned.
  await run(db, "UPDATE project SET owner_id = ? WHERE owner_id IS NULL AND (SELECT COUNT(*) FROM user) = 1", id);
  return row;
}

export async function getUserByEmail(db: Db, email: string): Promise<UserRow | null> {
  return (await all<UserRow>(db, "SELECT * FROM user WHERE email = ?", email))[0] ?? null;
}

export function saveSession(db: Db, tokenHash: string, userId: string, expiresAt: string): Promise<void> {
  return run(db, "INSERT INTO session (token_hash, user_id, expires_at) VALUES (?, ?, ?)", tokenHash, userId, expiresAt);
}

/** The account a session belongs to, or null when the session is unknown or has expired. */
export async function getSessionUser(db: Db, tokenHash: string): Promise<Pick<UserRow, "id" | "email"> | null> {
  const [row] = await all<Pick<UserRow, "id" | "email">>(
    db,
    "SELECT user.id AS id, user.email AS email FROM session JOIN user ON user.id = session.user_id WHERE session.token_hash = ? AND session.expires_at > ?",
    tokenHash,
    nowIso(),
  );
  return row ?? null;
}

/** How many attempts each bucket has since `since` (an ISO time). Buckets are counted in the database so the limit holds across server instances. */
export async function countAttempts(db: Db, buckets: string[], since: string): Promise<number[]> {
  const results = await db.batch(
    buckets.map((bucket) => ({ sql: "SELECT COUNT(*) AS n FROM attempt WHERE bucket = ? AND at > ?", args: [bucket, since] })),
    "read",
  );
  return results.map((r) => Number(r.rows[0].n));
}

/** Record one attempt in each bucket, and drop attempts older than `expired` (an ISO time). */
export async function recordAttempt(db: Db, buckets: string[], expired: string): Promise<void> {
  const at = nowIso();
  await db.batch(
    [
      { sql: "DELETE FROM attempt WHERE at <= ?", args: [expired] },
      ...buckets.map((bucket) => ({ sql: "INSERT INTO attempt (bucket, at) VALUES (?, ?)", args: [bucket, at] })),
    ],
    "write",
  );
}

export async function deleteSession(db: Db, tokenHash: string): Promise<void> {
  // Expired sessions of anyone are cleared on the way.
  await run(db, "DELETE FROM session WHERE token_hash = ? OR expires_at <= ?", tokenHash, nowIso());
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export type NewSource = Omit<Source, "sid">;

/** Sources are immutable once added: they get the next id and are never edited in place. */
export async function addSource(db: Db, projectId: string, source: NewSource, sha: string): Promise<Source> {
  // Highest id + 1, so ids are never reused after a source is removed. The id is
  // taken and the row written in one statement, so two uploads cannot share one.
  const [row] = await all<{ sid: string }>(
    db,
    `INSERT INTO source (project_id, sid, kind, title, authors, year, doi, url, license, container, text, sha256, created_at)
     SELECT ?, printf('s%04d', COALESCE(MAX(CAST(SUBSTR(sid, 2) AS INTEGER)), 0) + 1), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     FROM source WHERE project_id = ?
     RETURNING sid`,
    projectId,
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
    projectId,
  );
  return { ...source, sid: row.sid };
}

export async function appendEvent(
  db: Db,
  projectId: string,
  kind: EventKind,
  content: string,
  meta: Record<string, unknown> = {},
  /** Chat session the event is shown under. Defaults to the latest one. Sessions only group the view: the ledger keeps every event. */
  session?: number,
): Promise<LedgerEvent> {
  const at = nowIso();
  const inSession = Number.isInteger(session) && (session as number) > 0 ? (session as number) : null;
  // The next sequence number is taken and the row written in one statement.
  const [row] = await all<{ seq: number }>(
    db,
    `INSERT INTO event (project_id, seq, kind, content, meta, at, session)
     SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, COALESCE(?, MAX(session), 1)
     FROM event WHERE project_id = ?
     RETURNING seq`,
    projectId,
    kind,
    content,
    JSON.stringify(meta),
    at,
    inSession,
    projectId,
  );
  return { seq: Number(row.seq), kind, content, at };
}

const KIND_ROLE: Partial<Record<EventKind, AgentRole>> = {
  assistant: "chat",
  "agent:researcher": "researcher",
  "agent:writer": "writer",
  "agent:citation": "citation",
  "agent:reviewer": "reviewer",
};

/**
 * What an agent proposed, kept with its event so the panel can show the
 * proposal with its buttons again after a reload. `tab` is the agent tab the
 * request was made in.
 */
export type EventCard =
  | {
      kind: "draft";
      tab: AgentRole;
      did: string;
      docTitle: string;
      summary: string;
      blocks: DraftBlock[];
      droppedCitations: number;
      /** Tables and figures removed because their values were not found in a quoted passage. */
      droppedFigures?: number;
      /** Headings of the document the finished paper has no use for; removed on insert where still empty. */
      unused?: string[];
      /** Set once the author inserted or discarded the proposal. */
      status?: "inserted" | "discarded";
    }
  | { kind: "support"; tab: AgentRole; claim: string; supported: boolean; note: string; citations: CitationAttrs[]; droppedCitations: number };

/** An event as the agent panel shows it: with the agent it belongs to and its chat session. */
export interface TimelineEvent extends LedgerEvent {
  role: AgentRole;
  session: number;
  card?: EventCard;
  /** Sources Savant added on its own during this turn. */
  added?: { sid: string; title: string }[];
  /** What Savant asked the author before going on, each with the answers it suggests. */
  questions?: AuthorQuestion[];
  /** Savant stopped at the time limit of one request; the turn is to be continued. */
  paused?: boolean;
  /** Savant handed the writing to the Writer, which runs in a request of its own. */
  handoff?: { instruction: string; did: string }[];
  /** A message the app sent by itself to continue a paused turn. */
  auto?: boolean;
}

export interface AuthorQuestion {
  question: string;
  options: string[];
}

/** Merge fields into the stored details of one event. The text the model reads never changes. */
export async function patchEventMeta(db: Db, projectId: string, seq: number, patch: (meta: Record<string, unknown>) => Record<string, unknown>): Promise<boolean> {
  const [row] = await all<{ meta: string }>(db, "SELECT meta FROM event WHERE project_id = ? AND seq = ?", projectId, seq);
  if (!row) return false;
  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(row.meta) as Record<string, unknown>;
  } catch {
    // unreadable details are replaced
  }
  await run(db, "UPDATE event SET meta = ? WHERE project_id = ? AND seq = ?", JSON.stringify(patch(meta)), projectId, seq);
  return true;
}

export async function listTimeline(db: Db, projectId: string): Promise<TimelineEvent[]> {
  const rows = await all<{ seq: number; kind: string; content: string; at: string; meta: string; session: number }>(
    db,
    "SELECT seq, kind, content, at, meta, session FROM event WHERE project_id = ? ORDER BY seq",
    projectId,
  );
  return rows.map((e) => {
    const kind = e.kind as EventKind;
    let meta: { role?: unknown; card?: EventCard; added?: TimelineEvent["added"]; questions?: AuthorQuestion[]; paused?: boolean; handoff?: TimelineEvent["handoff"]; auto?: boolean } = {};
    try {
      meta = JSON.parse(e.meta) as typeof meta;
    } catch {
      // an event without readable details is still shown
    }
    const asked = meta.role;
    const role = KIND_ROLE[kind] ?? (typeof asked === "string" && asked in ROLE_SET ? (asked as AgentRole) : "chat");
    return {
      seq: Number(e.seq),
      kind,
      content: e.content,
      at: e.at,
      role,
      session: Number(e.session),
      ...(meta.card?.kind ? { card: meta.card } : {}),
      ...(Array.isArray(meta.added) && meta.added.length ? { added: meta.added } : {}),
      ...(Array.isArray(meta.questions) && meta.questions.length ? { questions: meta.questions } : {}),
      ...(meta.paused === true ? { paused: true } : {}),
      ...(Array.isArray(meta.handoff) && meta.handoff.length && meta.handoff.every((h) => typeof h?.instruction === "string" && typeof h?.did === "string") ? { handoff: meta.handoff } : {}),
      ...(meta.auto === true ? { auto: true } : {}),
    };
  });
}

const ROLE_SET: Record<AgentRole, true> = { chat: true, researcher: true, writer: true, reviewer: true, citation: true };

export async function upsertDocument(
  db: Db,
  projectId: string,
  doc: { did?: string; title: string; contentJson: unknown; contentText: string; ord?: number; numbering?: PageNumbering },
): Promise<string> {
  let did = doc.did;
  if (!did) {
    const [row] = await all<{ n: number }>(
      db,
      "SELECT COALESCE(MAX(CAST(SUBSTR(did, 2) AS INTEGER)), 0) AS n FROM document WHERE project_id = ?",
      projectId,
    );
    did = `d${pad(Number(row.n) + 1, 2)}`;
  }
  const ord =
    doc.ord ??
    Number(
      (
        await all<{ n: number }>(
          db,
          "SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM document WHERE project_id = ? AND did != ?",
          projectId,
          did,
        )
      )[0].n,
    );
  await run(
    db,
    `INSERT INTO document (project_id, did, ord, title, content_json, content_text, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, did) DO UPDATE SET
       title = excluded.title, content_json = excluded.content_json,
       content_text = excluded.content_text, updated_at = excluded.updated_at`,
    projectId,
    did,
    ord,
    doc.title,
    JSON.stringify(doc.contentJson),
    doc.contentText,
    nowIso(),
  );
  if (doc.numbering) await setDocumentNumbering(db, projectId, did, doc.numbering);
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

export async function loadSources(db: Db, projectId: string, withText = true): Promise<Source[]> {
  const cols = withText ? "*" : "sid, kind, title, authors, year, doi, url, license, container, '' AS text";
  const rows = await all<SourceRow>(db, `SELECT ${cols} FROM source WHERE project_id = ? ORDER BY sid`, projectId);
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

export async function loadLedger(db: Db, projectId: string): Promise<Ledger> {
  const project = await getProject(db, projectId);
  if (!project) throw new Error(`Unknown project: ${projectId}`);
  const [sources, eventRows, documentRows] = await Promise.all([
    loadSources(db, projectId),
    all<{ seq: number; kind: string; content: string; at: string }>(
      db,
      "SELECT seq, kind, content, at FROM event WHERE project_id = ? ORDER BY seq",
      projectId,
    ),
    all<{ did: string; title: string; content_text: string }>(
      db,
      "SELECT did, title, content_text FROM document WHERE project_id = ? ORDER BY ord, did",
      projectId,
    ),
  ]);
  return {
    projectId,
    projectTitle: project.title,
    sources,
    events: eventRows.map((e) => ({ seq: Number(e.seq), kind: e.kind as EventKind, content: e.content, at: e.at })),
    documents: documentRows.map<DraftDocument>((d) => ({ did: d.did, title: d.title, text: d.content_text })),
  };
}

/** How pages of a chapter are numbered: not at all, i ii iii, or 1 2 3. */
export type PageNumbering = "none" | "roman" | "arabic";

export function setDocumentNumbering(db: Db, projectId: string, did: string, numbering: PageNumbering): Promise<void> {
  return run(db, "UPDATE document SET numbering = ? WHERE project_id = ? AND did = ?", numbering, projectId, did);
}

export interface DocumentRow {
  did: string;
  numbering: PageNumbering;
  ord: number;
  title: string;
  contentJson: unknown;
  contentText: string;
}

export async function listDocuments(db: Db, projectId: string): Promise<DocumentRow[]> {
  const rows = await all<{
    did: string;
    ord: number;
    title: string;
    numbering: string;
    content_json: string;
    content_text: string;
  }>(
    db,
    "SELECT did, ord, title, numbering, content_json, content_text FROM document WHERE project_id = ? ORDER BY ord, did",
    projectId,
  );
  return rows.map((r) => ({
    did: r.did,
    ord: Number(r.ord),
    title: r.title,
    numbering: (["none", "roman", "arabic"].includes(r.numbering) ? r.numbering : "arabic") as PageNumbering,
    contentJson: JSON.parse(r.content_json),
    contentText: r.content_text,
  }));
}

export async function getSource(db: Db, projectId: string, sid: string): Promise<Source | null> {
  return (await loadSources(db, projectId)).find((s) => s.sid === sid) ?? null;
}

export async function listEvents(db: Db, projectId: string): Promise<LedgerEvent[]> {
  return (await loadLedger(db, projectId)).events;
}

export async function saveFindings(db: Db, projectId: string, runId: string, findings: { id: string }[]): Promise<void> {
  // One batch: the old findings go and the new ones arrive together, or not at all.
  await db.batch(
    [
      { sql: "DELETE FROM finding WHERE project_id = ?", args: [projectId] },
      ...findings.map((f) => ({
        sql: "INSERT INTO finding (project_id, id, run_id, payload, created_at) VALUES (?, ?, ?, ?, ?)",
        args: [projectId, f.id, runId, JSON.stringify(f), nowIso()],
      })),
    ],
    "write",
  );
}

export async function loadFindings<T>(db: Db, projectId: string): Promise<T[]> {
  const rows = await all<{ payload: string }>(db, "SELECT payload FROM finding WHERE project_id = ? ORDER BY rowid", projectId);
  return rows.map((r) => JSON.parse(r.payload) as T);
}

export async function updateProject(
  db: Db,
  projectId: string,
  patch: Partial<Pick<ProjectRow, "title" | "template" | "citation_style" | "page_setup">>,
): Promise<void> {
  for (const [key, value] of Object.entries(patch)) {
    if (!["title", "template", "citation_style", "page_setup"].includes(key)) continue;
    // A project always has a name.
    if (key === "title" && !String(value ?? "").trim()) continue;
    await run(db, `UPDATE project SET ${key} = ? WHERE id = ?`, value as string, projectId);
  }
}

export function saveCalibration(db: Db, projectId: string, charsPerToken: number, samples: number): Promise<void> {
  return run(db, "UPDATE project SET chars_per_token = ?, calibration_samples = ? WHERE id = ?", charsPerToken, samples, projectId);
}

export function renameDocument(db: Db, projectId: string, did: string, title: string): Promise<void> {
  return run(db, "UPDATE document SET title = ?, updated_at = ? WHERE project_id = ? AND did = ?", title, nowIso(), projectId, did);
}

export function deleteDocument(db: Db, projectId: string, did: string): Promise<void> {
  return run(db, "DELETE FROM document WHERE project_id = ? AND did = ?", projectId, did);
}

export function deleteSource(db: Db, projectId: string, sid: string): Promise<void> {
  return run(db, "DELETE FROM source WHERE project_id = ? AND sid = ?", projectId, sid);
}

/** Bibliographic fields can be corrected; the text of a source never changes. */
export function updateSourceMeta(
  db: Db,
  projectId: string,
  sid: string,
  meta: Pick<Source, "title" | "authors" | "year" | "doi" | "url" | "container">,
): Promise<void> {
  return run(
    db,
    "UPDATE source SET title = ?, authors = ?, year = ?, doi = ?, url = ?, container = ? WHERE project_id = ? AND sid = ?",
    meta.title,
    JSON.stringify(meta.authors),
    meta.year,
    meta.doi,
    meta.url,
    meta.container,
    projectId,
    sid,
  );
}

export async function deleteProject(db: Db, projectId: string): Promise<void> {
  // Children are removed explicitly: whether ON DELETE CASCADE applies depends on a per-connection setting.
  await db.batch(
    [
      ...["source", "event", "document", "finding"].map((table) => ({
        sql: `DELETE FROM ${table} WHERE project_id = ?`,
        args: [projectId],
      })),
      { sql: "DELETE FROM project WHERE id = ?", args: [projectId] },
    ],
    "write",
  );
}
