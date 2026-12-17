import {
  getDb,
  getProject,
  listDocuments,
  loadFindings,
  listTimeline,
  loadLedger,
  type TimelineEvent,
  loadSources,
  saveCalibration,
  type DocumentRow,
  type ProjectRow,
} from "./db";
import type { Finding } from "./agents/reviewer";
import { calibrate, newCalibration, planBudget, type Budget, type Calibration } from "./ledger/budget";
import type { Source } from "./ledger/schema";
import { serializeLedger } from "./ledger/serialize";

// Measured on real Savant usage for English scientific text (bench/results/spike.json).
const MEASURED_CHARS_PER_TOKEN = 4.95;

export function projectCalibration(project: ProjectRow): Calibration {
  return project.chars_per_token
    ? { charsPerToken: project.chars_per_token, samples: project.calibration_samples }
    : newCalibration(MEASURED_CHARS_PER_TOKEN);
}

/** Fold a finished request's real token count into the project's ratio. */
export function recordUsage(projectId: string, chars: number, promptTokens: number | undefined): void {
  if (!promptTokens) return;
  const db = getDb();
  const project = getProject(db, projectId);
  if (!project) return;
  const current = project.chars_per_token
    ? { charsPerToken: project.chars_per_token, samples: project.calibration_samples }
    : newCalibration();
  const next = calibrate(current, chars, promptTokens);
  saveCalibration(db, projectId, next.charsPerToken, next.samples);
}

export interface ProjectState {
  project: ProjectRow;
  documents: DocumentRow[];
  sources: (Omit<Source, "text"> & { chars: number })[];
  events: TimelineEvent[];
  findings: Finding[];
  context: Budget & { chars: number; measured: boolean };
}

export function getProjectState(projectId: string): ProjectState | null {
  const db = getDb();
  const project = getProject(db, projectId);
  if (!project) return null;
  const ledger = loadLedger(db, projectId);
  const chars = serializeLedger(ledger, "").chars.total;
  const calibration = projectCalibration(project);
  return {
    project,
    documents: listDocuments(db, projectId),
    sources: loadSources(db, projectId).map(({ text, ...meta }) => ({ ...meta, chars: text.length })),
    events: listTimeline(db, projectId),
    findings: loadFindings<Finding>(db, projectId),
    context: { ...planBudget(chars, calibration), chars, measured: Boolean(project.chars_per_token) },
  };
}
