import type { AvailabilityCause } from "../../runtimes/types";
import type { FailOver, SessionRoute } from "../../sessions/manager";

const CAUSES: Record<AvailabilityCause, string> = {
  rate_limit: "its quota is used up",
  auth: "its login failed",
  unreachable: "its runtime is unreachable or not installed",
  context_overflow: "its context overflowed",
};

const who = (r: SessionRoute) => `\`${r.ai}\` (${r.runtime} ${r.model})`;

/** The issue comment for a card's session that moved to the next AI of the list (ADR 0031). */
export function switchedComment(kind: "fang" | "chew", f: FailOver): string {
  const work = kind === "fang" ? "agent" : "review";
  return [
    `### boros switched this card's ${work} to another AI`,
    "",
    `${who(f.from)} could not go on: ${CAUSES[f.cause]}. It rests until ${f.until.toISOString()}, and the ${work} continues on ${who(f.to)}, the next eligible AI of the list.`,
  ].join("\n");
}

/**
 * The notification for a runtime that does not open (missing command, exits before any model turn), with its real
 * stderr. Null for any other cause, and when the AI was already resting: one notice per rest.
 */
export function unreachableNotice(f: FailOver): { title: string; body: string } | null {
  if (f.cause !== "unreachable" || !f.newlyResting) return null;
  const why = (f.detail ?? "no output").trim().slice(-200);
  return {
    title: `${f.from.runtime} does not open`,
    body: `${who(f.from)} rests until ${f.until.toISOString()}; the work continues on ${who(f.to)}. ${why}`,
  };
}

/** What the session's new AI is told: it takes over work another AI started in the same worktree. */
export function switchedNote(f: FailOver): string {
  return `The AI that was working on this card became unavailable (${CAUSES[f.cause]}) and you take over from it. Its work so far is in the worktree: read \`git status\`, \`git diff\` and \`git log\` before you go on, and do not start over.`;
}

/** The issue comment for a review that had to stay in the author's family: no other family was eligible. */
export function sameFamilyComment(reviewer: SessionRoute): string {
  return `### boros review: same-family review\n\nNo eligible reviewer of another family than the agent's was available, so ${who(reviewer)} of the same family (${reviewer.family}) reviewed this card.`;
}

/**
 * The session's routing note when a quota refusal moved its work to another AI (boros#1298): the fallback reason is
 * the quota, with the window that refused and its reset when the runtime told it.
 */
export function quotaFallbackNote(
  f: FailOver,
  quota: { window: "session" | "weekly"; resetsAt: string | null },
): string {
  const reset = quota.resetsAt ? `, resets at ${quota.resetsAt}` : ", reset unknown";
  return `Fallback: ${who(f.from)} was refused for quota (${quota.window} window${reset}); the work continues on ${who(f.to)}, the next eligible AI of the list.`;
}
