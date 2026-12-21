import type { Watch } from "@boros/shared";
import type { Hono } from "hono";

export interface WatchesRoutesDeps {
  hasProject: (slug: string) => boolean;
  /** The project's active watches and goals, read from the heart's own state (no backend call, no model). */
  list: (project: string) => Watch[];
}

/**
 * `GET /api/projects/:slug/watches` (boros#797): the project's active watches and goals. The live socket only tells
 * changes from when it opened, so a chat asks here when it opens and again after a reconnect.
 */
export function watchesRoutes(app: Hono, d: WatchesRoutesDeps): void {
  app.get("/api/projects/:slug/watches", (c) => {
    const slug = c.req.param("slug");
    if (!d.hasProject(slug)) return c.json({ error: `unknown project ${slug}` }, 404);
    return c.json(d.list(slug));
  });
}
