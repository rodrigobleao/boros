import type { InspectorContext } from "./types";

/**
 * The projects a call may read: a project's session reads its own project only, a global one any project (one when
 * the call names it, every one otherwise). A string is the refusal to answer.
 */
export function projectsOf(
  ctx: InspectorContext,
  asked: string | undefined,
): { project: string | null } | string {
  if (ctx.project === null) return { project: asked ?? null };
  if (asked !== undefined && asked !== ctx.project)
    return `This session belongs to project "${ctx.project}": it cannot inspect project "${asked}".`;
  return { project: ctx.project };
}

/** Whether a session of the inspecting session's reach may be read. */
export function canSee(ctx: InspectorContext, sessionProject: string | null): boolean {
  return ctx.project === null || ctx.project === sessionProject;
}

/** An ISO time, or null when the input is not one. */
export function isoTime(value: string): string | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
