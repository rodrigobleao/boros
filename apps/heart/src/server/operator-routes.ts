import type { Hono } from "hono";
// packages/shared/src/operator.ts is not exported from @boros/shared yet (a follow-up card adds it to its index).
import type { OperatorView } from "../../../../packages/shared/src/operator";

export interface OperatorRoutesDeps {
  /** The operator's record per incident type (`OperatorShadow.view`). */
  view: () => OperatorView;
}

/**
 * GET /api/operator (boros#1454): per incident type, the operator's mode (shadow or acting), its hits and misses, and
 * its latest scored proposals.
 */
export function operatorRoutes(app: Hono, d: OperatorRoutesDeps): void {
  app.get("/api/operator", (c) => c.json(d.view()));
}
