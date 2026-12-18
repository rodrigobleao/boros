import { ModelPerformanceQuery, type ModelPerformanceResponse } from "@boros/shared";
import type { Db } from "../db/database";
import { modelPerformanceCells } from "./performance";

/** GET /api/projects/:slug/model-performance: the query checked, then the cells; an error names what is wrong. */
export function readModelPerformance(
  db: Db,
  project: string,
  rawQuery: Record<string, string | undefined>,
  now: Date,
): { ok: true; body: ModelPerformanceResponse } | { ok: false; error: string } {
  const query = ModelPerformanceQuery.safeParse(rawQuery);
  if (!query.success)
    return {
      ok: false,
      error: query.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    };
  const { role, risk, days } = query.data;
  return {
    ok: true,
    body: {
      project,
      days,
      role: role ?? null,
      risk: risk ?? null,
      cells: modelPerformanceCells(db, project, { role, risk, days }, now),
    },
  };
}
