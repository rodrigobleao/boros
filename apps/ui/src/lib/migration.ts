import type { CardMigration } from "@boros/shared";

/** Where the heart lists the card storage migrations under way (FIX-48). */
export const MIGRATIONS_PATH = "/api/migrations";

/** Often while one runs, so its progress moves; seldom otherwise. */
export function migrationRefetchMs(migrations: readonly CardMigration[] | undefined): number {
  return migrations && migrations.length > 0 ? 5_000 : 60_000;
}

/** One line for a project's migration: how far it is, what failed and when it is tried again. */
export function migrationLine(m: CardMigration, now: number): string {
  const parts = [`${m.project}: moving cards to GitHub fields, ${m.done} of ${m.total}`];
  if (m.failures.length > 0) parts.push(`${m.failures.length} failed`);
  const minutes = m.retryAt ? Math.ceil((Date.parse(m.retryAt) - now) / 60_000) : 0;
  if (minutes > 0) parts.push(`retrying in ${minutes} min`);
  return parts.join(" · ");
}
