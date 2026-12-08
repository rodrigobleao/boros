import type { CardMigration } from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { MIGRATIONS_PATH, migrationLine, migrationRefetchMs } from "../lib/migration";

/** Progress and failures of card storage migrations (FIX-48); nothing when none is under way. */
export function MigrationBanner() {
  const migrations = useQuery({
    queryKey: ["migrations"],
    queryFn: () => api<CardMigration[]>("GET", MIGRATIONS_PATH),
    refetchInterval: (query) => migrationRefetchMs(query.state.data),
  });
  if (!migrations.data?.length) return null;
  return (
    <section className="border-b border-border bg-surface px-3 py-2 text-sm" aria-label="Card migration">
      {migrations.data.map((m) =>
        m.failures.length === 0 ? (
          <p key={m.project} className="text-muted">
            {migrationLine(m, Date.now())}
          </p>
        ) : (
          <details key={m.project} className="text-warning">
            <summary>{migrationLine(m, Date.now())}</summary>
            <ul className="mt-1 max-h-32 overflow-y-auto text-muted">
              {m.failures.map((f) => (
                <li key={f.card}>
                  {f.card}: {f.error}
                </li>
              ))}
            </ul>
          </details>
        ),
      )}
    </section>
  );
}
