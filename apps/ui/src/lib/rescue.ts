export interface RescueDeps {
  /** Ask the user what to fix; null when they cancel. */
  ask: () => string | null;
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  /** Open the rescue's own chat. */
  openSession: (sessionId: string) => Promise<void>;
}

export type RescueStart =
  | { kind: "started"; sessionId: string }
  | { kind: "cancelled" }
  | { kind: "failed"; notice: string };

function sessionOf(answer: unknown): string {
  const id = typeof answer === "object" && answer !== null && "sessionId" in answer ? answer.sessionId : null;
  if (typeof id !== "string" || !id) throw new Error("the heart did not answer with a session");
  return id;
}

/**
 * Start a rescue (ADR 0014) and open its chat. Every way it can fail (an empty goal, Face ID, the heart) comes back
 * as a notice for the user: a rescue never fails silently.
 */
export async function startRescue(project: string, deps: RescueDeps): Promise<RescueStart> {
  const answer = deps.ask();
  if (answer === null) return { kind: "cancelled" };
  const goal = answer.trim();
  if (!goal)
    return { kind: "failed", notice: "Rescue not started: describe what is broken or what must be fixed." };
  try {
    const sessionId = sessionOf(await deps.request("POST", `/api/projects/${project}/rescue`, { goal }));
    await deps.openSession(sessionId);
    return { kind: "started", sessionId };
  } catch (e) {
    return { kind: "failed", notice: `Rescue not started: ${e instanceof Error ? e.message : String(e)}` };
  }
}
