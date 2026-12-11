import type { DigestSweep, SweepMetrics } from "@boros/shared";
import type { Db } from "../db/database";
import type { SweepLedger } from "./ledger";

/** Days the per-week metrics look back. */
const WEEK_DAYS = 7;

/**
 * How a project's sweep ledger does (HEART-126): findings recorded per card merged in the last 7 days, items per sweep
 * card (each item counted with the last sweep card that took it), and the share of ended items that were obsolete.
 */
export function sweepMetrics(db: Db, project: string, now: Date): SweepMetrics {
  const since = new Date(now.getTime() - WEEK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const count = (sql: string, ...params: Array<string | number>): number =>
    db.get<{ n: number }>(sql, ...params)?.n ?? 0;
  const findings = count(
    "SELECT COUNT(*) AS n FROM sweep_items WHERE project = ? AND created_at >= ?",
    project,
    since,
  );
  const merged = count(
    "SELECT COUNT(*) AS n FROM digest_items WHERE project = ? AND kind = 'merged' AND created_at >= ?",
    project,
    since,
  );
  const sweeps = count(
    "SELECT COUNT(DISTINCT sweep_card) AS n FROM sweep_items WHERE project = ? AND sweep_card IS NOT NULL",
    project,
  );
  const sweptItems = count(
    "SELECT COUNT(*) AS n FROM sweep_items WHERE project = ? AND sweep_card IS NOT NULL",
    project,
  );
  const ended = count(
    "SELECT COUNT(*) AS n FROM sweep_items WHERE project = ? AND status IN ('done', 'obsolete', 'promoted')",
    project,
  );
  const obsolete = count(
    "SELECT COUNT(*) AS n FROM sweep_items WHERE project = ? AND status = 'obsolete'",
    project,
  );
  return {
    findings,
    merged,
    findingsPerMergedCard: merged > 0 ? findings / merged : null,
    sweeps,
    sweptItems,
    itemsPerSweep: sweeps > 0 ? sweptItems / sweeps : null,
    ended,
    obsolete,
    obsoleteShare: ended > 0 ? obsolete / ended : null,
  };
}

/** The digest's sweep section: the project's open items, oldest first, and its metrics. */
export function digestSweep(db: Db, ledger: SweepLedger, project: string, now: Date): DigestSweep {
  return {
    open: ledger.open(project).map((i) => ({
      id: i.id,
      title: i.title,
      path: i.path,
      detail: i.detail,
      kind: i.kind,
      card: i.card,
      reason: i.reason,
      failures: i.failures,
      createdAt: i.createdAt,
    })),
    metrics: sweepMetrics(db, project, now),
  };
}
