import { projectAccess } from "@/lib/auth";
import {
  addSource,
  deleteSource,
  getSource,
  updateSourceMeta,
  type NewSource,
} from "@/lib/db";
import { normalizeText, sha256 } from "@/lib/ledger/serialize";
import { keyFromRequest, serviceKeysFromRequest } from "@/lib/savant/key";
import { extractFile, extractMetadata, readLink, type Extracted } from "@/lib/sources/ingest";

type Ctx = { params: Promise<{ id: string }> };

const MAX_FILE_BYTES = 60 * 1024 * 1024;

/** Full text of one source, for the source viewer. */
export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const sid = new URL(request.url).searchParams.get("sid") ?? "";
  const source = await getSource(access.db, id, sid);
  if (!source) return Response.json({ error: "Source not found." }, { status: 404 });
  return Response.json({ source: { ...source, text: normalizeText(source.text) } });
}

interface Body {
  kind?: "file" | "link";
  title?: string;
  authors?: string[];
  year?: number | null;
  doi?: string | null;
  url?: string | null;
  container?: string | null;
  text?: string;
}

/**
 * Add a source in one of three ways:
 *  - multipart form with `file` (PDF, DOCX, TXT, MD): text and metadata are extracted;
 *  - JSON `{ url }`: the page or PDF behind the link is fetched and extracted;
 *  - JSON `{ title, text, ... }`: text pasted by the user, metadata as given.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db } = access;

  try {
    let extracted: Extracted | null = null;
    let kind: "file" | "link" = "file";
    let body: Body = {};

    if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const file = (await request.formData()).get("file");
      if (!(file instanceof File)) return Response.json({ error: "No file was uploaded." }, { status: 400 });
      if (file.size > MAX_FILE_BYTES) return Response.json({ error: "The file is larger than 60 MB." }, { status: 413 });
      extracted = await extractFile(file.name, new Uint8Array(await file.arrayBuffer()));
    } else {
      body = (await request.json()) as Body;
      if (body.url && !body.text) {
        // A site that refuses the download is read through Firecrawl when the author has a key for it.
        extracted = await readLink(body.url, serviceKeysFromRequest(request).firecrawl);
        kind = "link";
      }
    }

    let source: NewSource;
    if (extracted) {
      if (!extracted.text) return Response.json({ error: "The source has no readable text." }, { status: 400 });
      // Without a key the metadata falls back to the file name; the source is still added.
      const meta = await extractMetadata(extracted, keyFromRequest(request));
      source = { kind, ...meta, url: extracted.url, license: null, text: extracted.text };
    } else {
      const text = normalizeText(body.text ?? "");
      if (!text) return Response.json({ error: "The source has no readable text." }, { status: 400 });
      source = {
        kind: body.kind ?? "file",
        title: body.title?.trim() || "Untitled source",
        authors: body.authors ?? [],
        year: body.year ?? null,
        doi: body.doi ?? null,
        url: body.url ?? null,
        license: null,
        container: body.container ?? null,
        text,
      };
    }
    const saved = await addSource(db, id, source, sha256(source.text));
    return Response.json({ sid: saved.sid, title: saved.title, chars: saved.text.length });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 422 });
  }
}

/** Correct the bibliographic fields of a source. */
export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db } = access;
  const body = (await request.json()) as Body & { sid?: string };
  const current = body.sid ? await getSource(db, id, body.sid) : null;
  if (!current) return Response.json({ error: "Source not found." }, { status: 404 });
  await updateSourceMeta(db, id, current.sid, {
    title: body.title?.trim() || current.title,
    authors: Array.isArray(body.authors) ? body.authors.map((a) => String(a).trim()).filter(Boolean) : current.authors,
    year: body.year === undefined ? current.year : body.year ? Number(body.year) : null,
    doi: body.doi === undefined ? current.doi : body.doi?.trim() || null,
    url: body.url === undefined ? current.url : body.url?.trim() || null,
    container: body.container === undefined ? current.container : body.container?.trim() || null,
  });
  return Response.json({ ok: true });
}

export async function DELETE(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const sid = new URL(request.url).searchParams.get("sid") ?? "";
  await deleteSource(access.db, id, sid);
  return Response.json({ ok: true });
}
