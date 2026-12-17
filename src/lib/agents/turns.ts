/**
 * Turns of Savant that are running in this process, one per project.
 *
 * A turn belongs to the project, not to the browser tab that started it: it
 * goes on when the page is closed or reloaded, and only Stop ends it early.
 * Kept on `globalThis` so it survives dev-server module reloads.
 */
const g = globalThis as { __academicIdeTurns?: Map<string, AbortController> };
const turns = (g.__academicIdeTurns ??= new Map<string, AbortController>());

/** Claim the project for a new turn. Null when one is already running. */
export function startTurn(projectId: string): AbortController | null {
  if (turns.has(projectId)) return null;
  const controller = new AbortController();
  turns.set(projectId, controller);
  return controller;
}

export function endTurn(projectId: string, controller: AbortController): void {
  if (turns.get(projectId) === controller) turns.delete(projectId);
}

export const turnRunning = (projectId: string): boolean => turns.has(projectId);

/** The author pressed Stop. False when no turn is running. */
export function stopTurn(projectId: string): boolean {
  const controller = turns.get(projectId);
  controller?.abort();
  return Boolean(controller);
}
