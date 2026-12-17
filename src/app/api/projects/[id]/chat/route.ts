import { runAgent, type AgentMode } from "@/lib/agents/auto";
import { projectAccess } from "@/lib/auth";
import { appendEvent, loadLedger, type AuthorQuestion } from "@/lib/db";
import { estimateTokens } from "@/lib/ledger/budget";
import type { AgentRole, EventKind } from "@/lib/ledger/schema";
import { serializeLedger } from "@/lib/ledger/serialize";
import { projectCalibration, recordUsage } from "@/lib/project";
import { hasServerKey, stream } from "@/lib/savant/client";
import { describeError, errorResponse, isKeyError, keyFromRequest, SavantKeyError, serviceKeysFromRequest } from "@/lib/savant/key";

type Ctx = { params: Promise<{ id: string }> };

const ROLE_TASK: Record<Exclude<AgentRole, "reviewer">, string> = {
  // The chat tab is Savant as an agent with tools; its task is in lib/agents/auto.
  chat: "Reply to the latest user message in the history as a research partner. Be direct and specific. Cite sources by id, e.g. (s0012), and quote verbatim when a fact matters.",
  researcher:
    "You are the Researcher agent. Answer the latest user message by surveying ALL sources: what the evidence says, where sources agree, where they disagree, and what is missing. Cite source ids for every statement.",
  writer:
    "You are the Writer agent. Following the latest user message, write academic prose for the draft that is consistent with the sources, with decisions made earlier in the history, and with the existing draft. Put a marker like [[cite:s0012]] after every sentence that relies on a source. Do not state anything the sources do not support.",
  citation:
    "You are the Citation agent. For the latest user message, find the sources that support each claim. For each claim give the source id and a verbatim supporting quote, or say plainly that no source in the project supports it.",
};

const ROLE_EVENT: Record<Exclude<AgentRole, "reviewer">, EventKind> = {
  chat: "assistant",
  researcher: "agent:researcher",
  writer: "agent:writer",
  citation: "agent:citation",
};

/**
 * One turn of the single long session. The whole ledger is sent every time:
 * no summarizing, no compaction, no retrieval. Streams newline-delimited JSON.
 *
 * The chat tab runs Savant as an agent (`mode` auto or plan): it may search
 * for sources, add them, and hand writing to the Writer before it answers.
 * The other roles answer in one request.
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db, project } = access;
  const body = (await request.json()) as { message?: string; role?: AgentRole; session?: number; mode?: AgentMode; did?: string };
  const message = body.message?.trim();
  if (!message) return Response.json({ error: "Message is empty." }, { status: 400 });
  const role = body.role && body.role in ROLE_TASK ? (body.role as Exclude<AgentRole, "reviewer">) : "chat";
  // Checked before the message is saved, so a request without a key leaves no trace in the ledger.
  const apiKey = keyFromRequest(request);
  if (!apiKey && !hasServerKey()) return errorResponse(new SavantKeyError());

  const keys = serviceKeysFromRequest(request);
  const mode: AgentMode = body.mode === "plan" ? "plan" : "auto";
  await appendEvent(db, id, "user", message, role === "chat" ? { role, mode } : { role }, body.session);
  const encoder = new TextEncoder();
  const headers = { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" };

  if (role === "chat") {
    const agentStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown) => {
          try {
            controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
          } catch {
            // the author stopped the turn or closed the page: nobody is reading any more
          }
        };
        const added: { sid: string; title: string }[] = [];
        let questions: AuthorQuestion[] | null = null;
        // A search or the Writer can be silent for minutes; keep the connection in use meanwhile.
        const beat = setInterval(() => send({ type: "ping" }), 15_000);
        let said = "";
        const save = (meta: Record<string, unknown>) =>
          said.trim() ? appendEvent(db, id, "assistant", said.trim(), { mode, ...(added.length ? { added } : {}), ...(questions ? { questions } : {}), ...meta }, body.session) : null;
        try {
          for await (const event of runAgent({ db, project, mode, activeDid: body.did, session: body.session, apiKey, keys, signal: request.signal })) {
            if (event.type === "content") said += event.text;
            if (event.type === "sources") added.push({ sid: event.sid, title: event.title });
            if (event.type === "questions") questions = event.questions;
            if (event.type === "done") {
              if (!said.trim()) throw new Error("Savant returned no answer. Ask again.");
              const saved = await save({ usage: event.usage, latencyMs: event.latencyMs });
              await recordUsage(id, event.chars, event.usage?.promptTokens);
              send({ type: "done", event: saved, usage: event.usage, latencyMs: event.latencyMs });
            } else {
              send(event);
            }
          }
        } catch (error) {
          // What Savant already did (sources added, a proposal written) stays on record.
          if (said.trim()) {
            said = said.trimEnd();
            said += request.signal.aborted ? "\n\n(Stopped by the author.)" : `\n\n(Stopped: ${describeError(error)})`;
            await Promise.resolve(save({ failed: true })).catch(() => null);
          }
          send({ type: "error", message: describeError(error), key: isKeyError(error) });
        } finally {
          clearInterval(beat);
          try {
            controller.close();
          } catch {
            // already closed by the reader
          }
        }
      },
    });
    return new Response(agentStream, { headers });
  }

  const serialized = serializeLedger(await loadLedger(db, id), ROLE_TASK[role]);

  const bodyStream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          // the author stopped the turn or closed the page
        }
      };
      try {
        for await (const event of stream({
          messages: serialized.messages,
          estimatedInputTokens: estimateTokens(serialized.chars.total, projectCalibration(project)),
          cacheKey: `project-${id}`,
          effort: "high",
          maxTokens: 60_000,
          signal: request.signal,
          apiKey,
        })) {
          if (event.type === "done") {
            const saved = await appendEvent(db, id, ROLE_EVENT[role], event.result.content, {
              usage: event.result.usage,
              latencyMs: event.result.latencyMs,
            }, body.session);
            await recordUsage(id, serialized.chars.total, event.result.usage?.promptTokens);
            send({ type: "done", event: saved, usage: event.result.usage, latencyMs: event.result.latencyMs });
          } else {
            send(event);
          }
        }
      } catch (error) {
        send({ type: "error", message: describeError(error), key: isKeyError(error) });
      } finally {
        try {
          controller.close();
        } catch {
          // already closed by the reader
        }
      }
    },
  });
  return new Response(bodyStream, { headers });
}
