import { createHash } from "node:crypto";
import {
  type CardDetails,
  type Risk,
  RoutingExplainRequest,
  type RoutingExplanation,
  RoutingPreviewRequest,
  type RuntimeId,
  type Settings,
} from "@boros/shared";
import type { Hono } from "hono";
import type { UsageTracker } from "../feast/usage";
import { resolveRisk } from "../routing/resolve";
import { previewRouting, type RoutingFacts, resolveOptions, routingState } from "../routing/state";
import type { RuntimeStatus } from "../runtimes/types";
import { effectiveRisk } from "../scheduler/risk";
import type { SessionManager } from "../sessions/manager";
import type { SettingsStore } from "../settings/store";
import { aiPerformance } from "../usage-metrics";

/** Bind an edit to the saved inputs of the preview, including inherited defaults. */
export function routingRevision({ routing, ais, runtimes }: Settings): string {
  return createHash("sha256")
    .update(JSON.stringify([routing, ais, runtimes]))
    .digest("hex");
}

export interface RoutingDeps {
  heart: {
    sessions: Pick<SessionManager, "cooldowns" | "restCause" | "modelPerformance">;
    usage: Pick<UsageTracker, "all">;
    cardDetails(project: string, card: string): Promise<CardDetails | null>;
  };
  settings: SettingsStore;
  /** Each runtime's status on this Mac (installed, version). Absent: none is known to be installed. */
  runtimeStatus?: () => Promise<Partial<Record<RuntimeId, RuntimeStatus>>>;
  /** Runtimes that passed the isolation test. Absent: none did. */
  isolated?: (runtime: RuntimeId) => boolean;
}

/** The routing matrix API (ADR 0056). Saving the matrix stays PUT /api/settings, which asks for Face ID. */
export function routingRoutes(app: Hono, d: RoutingDeps): void {
  const facts = async (): Promise<RoutingFacts> => ({
    status: (await d.runtimeStatus?.()) ?? {},
    isolated: d.isolated ?? (() => false),
    restingUntil: (id) => d.heart.sessions.cooldowns.until(id),
    restCause: (id) => d.heart.sessions.restCause(id),
    usage: d.heart.usage.all(),
  });

  app.get("/api/routing", async (c) => {
    const settings = d.settings.get();
    const known = await facts();
    return c.json({
      ...routingState(settings, known),
      revision: routingRevision(settings),
      performance: aiPerformance(settings.ais, settings.routing.matrix, d.heart.sessions.modelPerformance()),
    });
  });

  app.post("/api/routing/preview", async (c) => {
    const body = RoutingPreviewRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const settings = d.settings.get();
    return c.json({
      ...previewRouting(settings, body.data, await facts()),
      performance: aiPerformance(
        body.data.ais ?? settings.ais,
        body.data.matrix,
        d.heart.sessions.modelPerformance(),
      ),
    });
  });

  // 'Who takes this?': every role's chain at the card's risk, with the reason for every skipped link.
  app.post("/api/routing/explain", async (c) => {
    const body = RoutingExplainRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.message }, 400);
    let risk: Risk;
    if ("risk" in body.data) risk = body.data.risk;
    else {
      const details = await d.heart.cardDetails(body.data.project, body.data.card);
      if (!details) return c.json({ error: `unknown card ${body.data.project}/${body.data.card}` }, 404);
      // The risk the card runs at: a boros card in a sensitive area is high whatever it says (scheduler/risk.ts).
      risk = effectiveRisk(details.card, body.data.project, d.settings.get());
    }
    const explanation: RoutingExplanation = {
      risk,
      roles: resolveRisk(d.settings.get(), risk, resolveOptions(await facts())),
    };
    return c.json(explanation);
  });
}
