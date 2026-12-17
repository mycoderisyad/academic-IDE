import {
  getDb,
  getProject,
  listDocuments,
  loadFindings,
  listTimeline,
  loadLedger,
  type TimelineEvent,
  saveCalibration,
  type DocumentRow,
  type ProjectRow,
} from "./db";
import type { Finding } from "./agents/reviewer";
import { calibrate, newCalibration, planBudget, type Budget, type Calibration } from "./ledger/budget";
import type { Source } from "./ledger/schema";
import { hasServerKey } from "./savant/client";
import { serializeLedger } from "./ledger/serialize";

// Measured on real Savant usage for English scientific text (bench/results/spike.json).
const MEASURED_CHARS_PER_TOKEN = 4.95;

export function projectCalibration(project: ProjectRow): Calibration {
  return project.chars_per_token
    ? { charsPerToken: project.chars_per_token, samples: project.calibration_samples }
    : newCalibration(MEASURED_CHARS_PER_TOKEN);
}

/** Fold a finished request's real token count into the project's ratio. */
export async function recordUsage(projectId: string, chars: number, promptTokens: number | undefined): Promise<void> {
  if (!promptTokens) return;
  const db = await getDb();
  const project = await getProject(db, projectId);
  if (!project) return;
  const current = project.chars_per_token
    ? { charsPerToken: project.chars_per_token, samples: project.calibration_samples }
    : newCalibration();
  const next = calibrate(current, chars, promptTokens);
  await saveCalibration(db, projectId, next.charsPerToken, next.samples);
}

export interface ProjectState {
  project: ProjectRow;
  documents: DocumentRow[];
  sources: (Omit<Source, "text"> & { chars: number })[];
  events: TimelineEvent[];
  findings: Finding[];
  context: Budget & { chars: number; measured: boolean };
  /** The server has a SubQ key of its own; without one the author must bring theirs. */
  serverKey: boolean;
}

export async function getProjectState(projectId: string): Promise<ProjectState | null> {
  const db = await getDb();
  const project = await getProject(db, projectId);
  if (!project) return null;
  const ledger = await loadLedger(db, projectId);
  const chars = serializeLedger(ledger, "").chars.total;
  const calibration = projectCalibration(project);
  return {
    project,
    documents: await listDocuments(db, projectId),
    sources: ledger.sources.map(({ text, ...meta }) => ({ ...meta, chars: text.length })),
    events: await listTimeline(db, projectId),
    findings: await loadFindings<Finding>(db, projectId),
    context: { ...planBudget(chars, calibration), chars, measured: Boolean(project.chars_per_token) },
    serverKey: hasServerKey(),
  };
}
