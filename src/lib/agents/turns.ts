/**
 * Turns of Savant that are running in this process, one per project.
 *
 * A turn belongs to the project, not to the browser tab that started it: it
 * goes on when the page is closed or reloaded, and only Stop ends it early.
 * Kept on `globalThis` so it survives dev-server module reloads.
 */
const g = globalThis as { __academicIdeTurns?: Map<string, { controller: AbortController; at: number }> };
const turns = (g.__academicIdeTurns ??= new Map<string, { controller: AbortController; at: number }>());

/**
 * A serverless host can end a request without running its cleanup; the turn it carried would look
 * alive for ever. There no request outlives the limit, so an older entry is a dead one.
 */
const STALE_MS = process.env.VERCEL ? 330_000 : Infinity;

function live(projectId: string) {
  const turn = turns.get(projectId);
  if (turn && Date.now() - turn.at > STALE_MS) {
    turns.delete(projectId);
    return undefined;
  }
  return turn;
}

/** Claim the project for a new turn. Null when one is already running. */
export function startTurn(projectId: string): AbortController | null {
  if (live(projectId)) return null;
  const controller = new AbortController();
  turns.set(projectId, { controller, at: Date.now() });
  return controller;
}

export function endTurn(projectId: string, controller: AbortController): void {
  if (turns.get(projectId)?.controller === controller) turns.delete(projectId);
}

export const turnRunning = (projectId: string): boolean => Boolean(live(projectId));

/** The author pressed Stop. False when no turn is running. */
export function stopTurn(projectId: string): boolean {
  const turn = live(projectId);
  turn?.controller.abort();
  return Boolean(turn);
}
