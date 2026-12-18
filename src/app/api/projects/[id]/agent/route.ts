import { proposeDraft, proposeSupport } from "@/lib/agents/actions";
import { projectAccess } from "@/lib/auth";
import { appendEvent, patchEventMeta } from "@/lib/db";
import { hasServerKey, parseEffort } from "@/lib/savant/client";
import { errorResponse, keyFromRequest, SavantKeyError } from "@/lib/savant/key";

type Ctx = { params: Promise<{ id: string }> };

/** Seconds a serverless host lets one request run (Vercel). The Writer needs all of them for a whole paper. */
export const maxDuration = 300;

interface Body {
  action?: "write" | "support" | "card";
  /** card: the event whose proposal the author inserted or discarded. */
  seq?: number;
  status?: "inserted" | "discarded";
  /** write: what the author wants written. */
  instruction?: string;
  /** write: the document the text is for. */
  did?: string;
  /** support: the sentence that needs evidence. */
  claim?: string;
  /** write: Savant handed the writing over; the proposal belongs to its tab and the request is already on record. */
  from?: "chat";
  /** write, from Savant: false while more parts of the same paper are still to be written. */
  last?: boolean;
  /** Reasoning effort the author chose: low, high or max. */
  effort?: string;
  /** Chat session the request and its answer are shown under. */
  session?: number;
}

/**
 * Structured agent actions. Both read the whole ledger in one request and
 * return citations whose passages were verified against the source text.
 *  - write:   the Writer proposes new text; the author inserts or discards it.
 *  - support: the Citation agent looks for evidence for one sentence.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db, project } = access;
  const body = (await request.json()) as Body;

  // Remember what the author did with a proposal, so it is not offered again after a reload.
  if (body.action === "card") {
    const status = body.status === "inserted" || body.status === "discarded" ? body.status : null;
    if (!status || !Number.isInteger(body.seq)) return Response.json({ error: "Unknown proposal." }, { status: 400 });
    const found = await patchEventMeta(db, id, body.seq as number, (meta) =>
      meta.card && typeof meta.card === "object" ? { ...meta, card: { ...meta.card, status } } : meta,
    );
    return found ? Response.json({ ok: true }) : Response.json({ error: "Unknown proposal." }, { status: 404 });
  }
  // Checked before the request is saved, so one without a key leaves no trace in the ledger.
  const apiKey = keyFromRequest(request);
  if (!apiKey && !hasServerKey()) return errorResponse(new SavantKeyError());
  const run = { db, project, session: body.session, apiKey, signal: request.signal, effort: parseEffort(body.effort) };

  try {
    if (body.action === "write") {
      const instruction = body.instruction?.trim();
      if (!instruction || !body.did) return Response.json({ error: "Instruction and document are required." }, { status: 400 });
      if (body.from === "chat") return Response.json(await proposeDraft({ ...run, tab: "chat" }, instruction, body.did, body.last !== false));
      await appendEvent(db, id, "user", `[to Writer, for ${body.did}] ${instruction}`, { role: "writer" }, body.session);
      return Response.json(await proposeDraft({ ...run, tab: "writer" }, instruction, body.did));
    }

    if (body.action === "support") {
      const claim = body.claim?.trim();
      if (!claim) return Response.json({ error: "Select or type the sentence that needs a citation." }, { status: 400 });
      await appendEvent(db, id, "user", `[to Citation] Find evidence for: "${claim}"`, { role: "citation" }, body.session);
      return Response.json(await proposeSupport({ ...run, tab: "citation" }, claim));
    }

    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return errorResponse(error);
  }
}
