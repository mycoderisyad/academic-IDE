import { randomUUID } from "node:crypto";
import { runReview } from "@/lib/agents/reviewer";
import { projectAccess } from "@/lib/auth";
import { appendEvent, loadLedger, saveFindings } from "@/lib/db";
import { projectCalibration, recordUsage } from "@/lib/project";
import { parseEffort } from "@/lib/savant/client";
import { errorResponse, keyFromRequest } from "@/lib/savant/key";

type Ctx = { params: Promise<{ id: string }> };

/** Seconds a serverless host lets one request run (Vercel). */
export const maxDuration = 300;

/** Contradiction scan over the entire ledger in a single Savant request. */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const access = await projectAccess(id);
  if (access instanceof Response) return access;
  const { db, project } = access;
  const { session, effort } = (await request.json().catch(() => ({}))) as { session?: number; effort?: string };
  try {
    const run = await runReview(await loadLedger(db, id), {
      calibration: projectCalibration(project),
      relocate: true,
      effort: parseEffort(effort),
      apiKey: keyFromRequest(request),
    });
    await saveFindings(db, id, randomUUID(), run.findings);
    await recordUsage(id, run.chars, run.usage?.promptTokens);
    await appendEvent(
      db,
      id,
      "agent:reviewer",
      run.findings.length
        ? run.findings
            .map((f) => `[${f.type}, ${f.severity}] ${f.a.ref} vs ${f.b.ref}: ${f.explanation}`)
            .join("\n")
        : "No contradictions found.",
      { usage: run.usage, rejected: run.rejected.length },
      session,
    );
    return Response.json({
      findings: run.findings,
      rejected: run.rejected.length,
      groundingRate: run.groundingRate,
      usage: run.usage,
      latencyMs: run.latencyMs,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
