import { projectAccess } from "@/lib/auth";
import {
  deleteDocument,
  renameDocument,
  setDocumentNumbering,
  upsertDocument,
  type PageNumbering,
} from "@/lib/db";
import { docToText, EMPTY_DOC, type Node } from "@/lib/doc/tiptap";

type Ctx = { params: Promise<{ id: string }> };

interface Body {
  did?: string;
  title?: string;
  contentJson?: Node;
  numbering?: PageNumbering;
}

/**
 * Create a document (no `did`) or save one (with `did`). The plain text that
 * goes into the ledger is always derived on the server from the editor JSON,
 * so citations appear to the model as `[[cite:s0012]]`.
 */
export async function PUT(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db } = access;
  const body = (await request.json()) as Body;
  const contentJson = body.contentJson ?? EMPTY_DOC;
  const did = await upsertDocument(db, id, {
    did: body.did,
    title: body.title?.trim() || "Untitled",
    contentJson,
    contentText: docToText(contentJson),
  });
  return Response.json({ did });
}

/** Rename a document or change how its pages are numbered. */
export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db } = access;
  const body = (await request.json()) as Body;
  if (!body.did) return Response.json({ error: "did is required." }, { status: 400 });
  if (body.title?.trim()) await renameDocument(db, id, body.did, body.title.trim());
  if (body.numbering && ["none", "roman", "arabic"].includes(body.numbering)) {
    await setDocumentNumbering(db, id, body.did, body.numbering);
  }
  return Response.json({ ok: true });
}

export async function DELETE(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  await deleteDocument(access.db, id, new URL(request.url).searchParams.get("did") ?? "");
  return Response.json({ ok: true });
}
