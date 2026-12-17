import { randomUUID } from "node:crypto";
import { runReview } from "@/lib/agents/reviewer";
import { appendEvent, getDb, getProject, loadLedger, saveFindings } from "@/lib/db";
import { projectCalibration, recordUsage } from "@/lib/project";

type Ctx = { params: Promise<{ id: string }> };

/** Contradiction scan over the entire ledger in a single Savant request. */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const db = getDb();
  const project = getProject(db, id);
  if (!project) return Response.json({ error: "Project not found." }, { status: 404 });
  const { session } = (await request.json().catch(() => ({}))) as { session?: number };
  try {
    const run = await runReview(loadLedger(db, id), { calibration: projectCalibration(project), relocate: true });
    saveFindings(db, id, randomUUID(), run.findings);
    recordUsage(id, run.chars, run.usage?.promptTokens);
    appendEvent(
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
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
