import { appendEvent, loadLedger, type Db, type EventCard, type ProjectRow } from "../db";
import type { AgentRole } from "../ledger/schema";
import { projectCalibration, recordUsage } from "../project";
import { figureText } from "../doc/figure";
import type { ReasoningEffort } from "../savant/client";
import { tidyBlocks, writerGuide } from "../templates";
import { findSupport, runWriter, type DraftProposal, type SupportResult } from "./writer";

/**
 * The Writer and Citation agents as the routes run them: one request over the
 * whole ledger, usage recorded, and the outcome appended to the history so
 * later turns know what was proposed. Shared by the agent buttons and by
 * Savant when it decides to write or look for evidence on its own.
 */

interface Run {
  db: Db;
  project: ProjectRow;
  session?: number;
  apiKey?: string;
  /** The agent tab the request came from; the proposal is shown there. */
  tab: AgentRole;
  signal?: AbortSignal;
  /** Reasoning effort the author chose; without it each agent uses its own. */
  effort?: ReasoningEffort;
}

/** `final`: the request completes the paper, so the Writer may name template headings the paper has no use for. */
export async function proposeDraft(run: Run, instruction: string, did: string, final = false): Promise<DraftProposal & { seq: number; did: string }> {
  const { db, project } = run;
  const written = await runWriter(await loadLedger(db, project.id), instruction, did, {
    calibration: projectCalibration(project),
    guide: writerGuide(project.template),
    apiKey: run.apiKey,
    signal: run.signal,
    effort: run.effort,
    final,
  });
  // What the template already has a place for (reference list, title page lines, a second title) is not proposed again.
  const proposal = { ...written, blocks: tidyBlocks(project.template, written.blocks) };
  const docTitle = (await loadLedger(db, project.id)).documents.find((d) => d.did === did)?.title ?? did;
  const card: EventCard = { kind: "draft", tab: run.tab, did, docTitle, summary: proposal.summary, blocks: proposal.blocks, droppedCitations: proposal.droppedCitations, droppedFigures: proposal.droppedFigures, ...(proposal.unused.length ? { unused: proposal.unused } : {}) };
  await recordUsage(project.id, proposal.chars, proposal.usage?.promptTokens);
  const prose = proposal.blocks
    .map((b) => {
      if (b.type === "heading") return `${"#".repeat(b.level)} ${b.sentences.map((s) => s.text).join(" ")}`;
      const said = b.sentences.map((s) => `${s.text}${s.citations.map((c) => ` [[cite:${c.sid}]]`).join("")}`).join(" ");
      if (b.type === "table" && b.table) return [said, b.table.header.join(" | "), ...b.table.rows.map((r) => r.join(" | "))].join("\n");
      if (b.type === "figure" && b.figure) return `${figureText(b.figure)}\n${said}`;
      return said;
    })
    .join("\n\n");
  const event = await appendEvent(
    db,
    project.id,
    "agent:writer",
    `${proposal.summary}\n\nProposed text for ${did}:\n${prose}`,
    { usage: proposal.usage, latencyMs: proposal.latencyMs, droppedCitations: proposal.droppedCitations, card },
    run.session,
  );
  return { ...proposal, seq: event.seq, did };
}

export async function proposeSupport(run: Run, claim: string): Promise<SupportResult & { seq: number; claim: string }> {
  const { db, project } = run;
  const result = await findSupport(await loadLedger(db, project.id), claim, {
    calibration: projectCalibration(project),
    apiKey: run.apiKey,
    signal: run.signal,
    effort: run.effort,
  });
  const card: EventCard = { kind: "support", tab: run.tab, claim, supported: result.supported, note: result.note, citations: result.citations, droppedCitations: result.droppedCitations };
  await recordUsage(project.id, result.chars, result.usage?.promptTokens);
  const event = await appendEvent(
    db,
    project.id,
    "agent:citation",
    result.supported
      ? `Supported by ${result.citations.map((c) => `${c.sid} ("${c.quote}")`).join("; ")}. ${result.note}`
      : `No source in the project supports this sentence. ${result.note}`,
    { usage: result.usage, latencyMs: result.latencyMs, droppedCitations: result.droppedCitations, card },
    run.session,
  );
  return { ...result, claim, seq: event.seq };
}
