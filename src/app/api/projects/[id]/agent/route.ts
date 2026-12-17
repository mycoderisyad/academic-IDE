import { findSupport, runWriter } from "@/lib/agents/writer";
import { projectAccess } from "@/lib/auth";
import { appendEvent, loadLedger } from "@/lib/db";
import { projectCalibration, recordUsage } from "@/lib/project";
import { hasServerKey } from "@/lib/savant/client";
import { errorResponse, keyFromRequest, SavantKeyError } from "@/lib/savant/key";
import { writerGuide } from "@/lib/templates";

type Ctx = { params: Promise<{ id: string }> };

interface Body {
  action?: "write" | "support";
  /** write: what the author wants written. */
  instruction?: string;
  /** write: the document the text is for. */
  did?: string;
  /** support: the sentence that needs evidence. */
  claim?: string;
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
  const calibration = projectCalibration(project);
  // Checked before the request is saved, so one without a key leaves no trace in the ledger.
  const apiKey = keyFromRequest(request);
  if (!apiKey && !hasServerKey()) return errorResponse(new SavantKeyError());

  try {
    if (body.action === "write") {
      const instruction = body.instruction?.trim();
      if (!instruction || !body.did) return Response.json({ error: "Instruction and document are required." }, { status: 400 });
      await appendEvent(db, id, "user", `[to Writer, for ${body.did}] ${instruction}`, { role: "writer" }, body.session);
      const proposal = await runWriter(await loadLedger(db, id), instruction, body.did, { calibration, guide: writerGuide(project.template), apiKey });
      await recordUsage(id, proposal.chars, proposal.usage?.promptTokens);
      const prose = proposal.blocks
        .map((b) =>
          b.type === "heading"
            ? `${"#".repeat(b.level)} ${b.sentences.map((s) => s.text).join(" ")}`
            : b.sentences.map((s) => `${s.text}${s.citations.map((c) => ` [[cite:${c.sid}]]`).join("")}`).join(" "),
        )
        .join("\n\n");
      const event = await appendEvent(db, id, "agent:writer", `${proposal.summary}\n\nProposed text for ${body.did}:\n${prose}`, {
        usage: proposal.usage,
        latencyMs: proposal.latencyMs,
        droppedCitations: proposal.droppedCitations,
      }, body.session);
      return Response.json({ ...proposal, seq: event.seq, did: body.did });
    }

    if (body.action === "support") {
      const claim = body.claim?.trim();
      if (!claim) return Response.json({ error: "Select or type the sentence that needs a citation." }, { status: 400 });
      await appendEvent(db, id, "user", `[to Citation] Find evidence for: "${claim}"`, { role: "citation" }, body.session);
      const result = await findSupport(await loadLedger(db, id), claim, { calibration, apiKey });
      await recordUsage(id, result.chars, result.usage?.promptTokens);
      const event = await appendEvent(
        db,
        id,
        "agent:citation",
        result.supported
          ? `Supported by ${result.citations.map((c) => `${c.sid} ("${c.quote}")`).join("; ")}. ${result.note}`
          : `No source in the project supports this sentence. ${result.note}`,
        { usage: result.usage, latencyMs: result.latencyMs, droppedCitations: result.droppedCitations },
        body.session,
      );
      return Response.json({ ...result, claim, seq: event.seq });
    }

    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return errorResponse(error);
  }
}
