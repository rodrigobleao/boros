import type { IdleReason } from "@boros/shared";

/** The idle reason the heart gave for a project, or null (no project, none given, or something runs). */
export function idleReasonOf(
  reasons: Record<string, IdleReason | null> | undefined,
  project: string | undefined,
): IdleReason | null {
  return (project ? reasons?.[project] : null) ?? null;
}
