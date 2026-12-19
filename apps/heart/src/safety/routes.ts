import { KillRequest } from "@boros/shared";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Safety } from "./safety";

export interface SafetyRoutesDeps {
  /** Read on each request: partial hearts built in tests may have none. */
  safety: () => Pick<Safety, "view" | "engage" | "release" | "closeBreaker">;
  /** Whether a project of that slug is registered. */
  hasProject: (slug: string) => boolean;
}

const CliKill = z.strictObject({ project: z.string().trim().min(1).optional() });
const CliBreaker = z.strictObject({ project: z.string().trim().min(1) });

/**
 * The safety API (HEART-36): GET /api/safety, POST /api/safety/kill, POST /api/safety/breakers/:project/close, and
 * the CLI's `boros kill [project]`, `boros revive [project]` and `boros breaker close <project>` (POST /api/cli/kill,
 * /api/cli/revive, /api/cli/breaker/close). A brake needs no Face ID: engaging, releasing and closing are all recorded
 * in the digest.
 */
export function safetyRoutes(app: Hono, d: SafetyRoutesDeps): void {
  const unknown = (c: Context, slug: string) => c.json({ error: `no project ${slug}` }, 404);
  const body = async (c: Context): Promise<unknown> => c.req.json().catch(() => null);
  const switchKill = (c: Context, project: string | undefined, engaged: boolean, reason?: string) => {
    if (project !== undefined && !d.hasProject(project)) return unknown(c, project);
    const safety = d.safety();
    const reply = engaged
      ? safety.engage(project ?? null, reason ?? "engaged by the user")
      : safety.release(project ?? null);
    return c.json({ reply, safety: safety.view() });
  };

  app.get("/api/safety", (c) => c.json(d.safety().view()));
  app.post("/api/safety/kill", async (c) => {
    const parsed = KillRequest.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "expected { project?, engaged, reason? }" }, 400);
    return switchKill(c, parsed.data.project, parsed.data.engaged, parsed.data.reason);
  });
  const closeBreaker = (c: Context, project: string) => {
    if (!d.hasProject(project)) return unknown(c, project);
    const safety = d.safety();
    return c.json({ reply: safety.closeBreaker(project), safety: safety.view() });
  };
  app.post("/api/safety/breakers/:project/close", (c) => closeBreaker(c, c.req.param("project")));
  app.post("/api/cli/breaker/close", async (c) => {
    const parsed = CliBreaker.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "breaker close takes a project" }, 400);
    return closeBreaker(c, parsed.data.project);
  });
  app.post("/api/cli/kill", async (c) => {
    const parsed = CliKill.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "kill takes an optional project" }, 400);
    return switchKill(c, parsed.data.project, true, "engaged with `boros kill`");
  });
  app.post("/api/cli/revive", async (c) => {
    const parsed = CliKill.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "revive takes an optional project" }, 400);
    return switchKill(c, parsed.data.project, false);
  });
}
