import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AcceptDigestRequest,
  AcknowledgeDigestRequest,
  AnalysisType,
  ApproveBatchRequest,
  ChatMode,
  ClientMessage,
  Command,
  type CommandReply,
  CreateChatRequest,
  CreateIdeaRequest,
  DEFAULT_USAGE_RANGE,
  DropSweepItemRequest,
  EditCardRequest,
  EventSubject,
  EventsQuery,
  IdeaId,
  InboxQuery,
  ideaTitle,
  MemoryName,
  MemoryType,
  type QueueEntry,
  RenameChatRequest,
  ReviewFindingsRequest,
  type ReviewState,
  RuntimeId,
  SelfConsumptionMode,
  type ServerMessage,
  SetChatModeRequest,
  SetModelOverrideRequest,
  StartInterviewsRequest,
  StartReviewRequest,
  SwapDecisionRequest,
  Tier,
  USAGE_FORECAST_NOTE,
  USAGE_RANGES,
  UsageRange,
} from "@boros/shared";
import { serveStatic } from "@hono/node-server/serve-static";
import { createNodeWebSocket } from "@hono/node-ws";
import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
// packages/shared/src/operator.ts is not exported from @boros/shared yet (a follow-up card adds it to its index).
import { OPERATOR_PROMOTE_AFTER } from "../../../../packages/shared/src/operator";
import { analysisTypes } from "../analysis/analysis";
import { applyProposals, recoverInterrupted, skipProposals } from "../analysis/session";
import type { Passkeys } from "../auth/passkeys";
import { buildStory, watchCardStories } from "../card-story/projection";
import { decisionLines } from "../decisions/format";
import { digestText } from "../digest/digest";
import { followEvents } from "../events/stream";
import { windowLabel } from "../feast/usage";
import type { Heart } from "../heart";
import { idleReason } from "../heart/idle-reason";
import type { UserTap } from "../metrics/flow";
import type { OperatorShadow } from "../operator/shadow";
import { lastCostText, requestAnalysis } from "../review/run";
import { resolveCell } from "../routing/resolve";
import type { RuntimeStatus } from "../runtimes/types";
import { safetyRoutes } from "../safety/routes";
import { RetryReason } from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";
import { cardAttempts } from "../supervision/cards";
import { cardTimeline } from "../timeline/read-model";
import { maskSecrets } from "../transcripts/mask";
import { catalogueModelFor, modelQuotaCosts, PHASES, QUOTA_RATE_DAYS } from "../usage/ledger";
import { readModelPerformance } from "../usage-metrics/api";
import { activityRoutes } from "./activity-routes";
import { bearerMatches } from "./cli-token";
import { operatorRoutes } from "./operator-routes";
import { projectStatus } from "./projectStatus";
import { releaseRoutes } from "./release";
import { maskReview, withReview } from "./review-routes";
import { routingRevision, routingRoutes } from "./routing";
import { watchesRoutes } from "./watches-routes";

const COOKIE = "boros_session";

export interface AppDeps {
  heart: Heart;
  settings: SettingsStore;
  passkeys: Passkeys;
  uiDist: string;
  settingsRepo: string;
  /** Only for local development and tests: skip passkeys. Never enabled by `boros start`. */
  authDisabled?: boolean;
  /** Token of the local `boros` CLI (ADR 0022). Absent, the /api/cli endpoints stay closed. */
  cliToken?: string;
  /** First-run checklist (decision G7): what is still missing on this Mac. */
  setup?: () => Promise<SetupItem[]>;
  /** Each runtime's status on this Mac, for the AI page and the routing matrix (ADR 0056). */
  runtimeStatus?: () => Promise<Partial<Record<RuntimeId, RuntimeStatus>>>;
  /** Runtimes that passed the isolation test: the same predicate the sessions use. */
  isolated?: (runtime: RuntimeId) => boolean;
}

export interface SetupItem {
  id: string;
  label: string;
  done: boolean;
  /** What to do when it is not done. */
  fix: string;
}

function origin(c: Context): { origin: string; rpID: string } {
  const host =
    (c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "localhost").split(",")[0]?.trim() ??
    "localhost";
  const proto = c.req.header("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return { origin: `${proto}://${host}`, rpID: host.split(":")[0] ?? "localhost" };
}

/**
 * Interview an open idea: a new free chat opens with the idea's text and the idea leaves the column. When the chat
 * never gets the text, the idea goes back on the column and the chat is archived.
 */
function interviewIdea(h: Heart, slug: string, idea: NonNullable<ReturnType<Heart["ideas"]["get"]>>) {
  const session = h.createChat(slug, ideaTitle(idea.text));
  h.ideas.interview(slug, idea.id, session.id);
  // The idea is a message for the head, never a typed command (`lick stop` as an idea must not run it): it goes
  // straight to the head's turn, past the chat's command shortcut.
  const info = h.sessions.get(session.id) ?? session;
  void h.systemEvents
    .userMessage(h.hub, info, async () => {
      // The steps a typed message takes before the head's turn (takeChat): note the activity and refresh the board.
      // Server tests build the app with partial fake hearts: a step the heart lacks is skipped.
      if (typeof h.now === "function") h.d?.db.kvSet("activity.last", h.now().toISOString());
      if (info.project && typeof h.refreshStatus === "function") await h.refreshStatus(info.project);
      await h.headTurn(info, idea.text, "user");
    })
    .catch((e) => {
      try {
        if (!h.sessions.messages(session.id).some((m) => m.role === "user")) {
          h.ideas.reopen(idea.id, session.id);
          h.archiveChat(session.id);
        }
      } finally {
        h.problem(e, "the opening message of an idea's chat");
      }
    });
  return session;
}

/** The connection a live socket writes to. */
export interface LiveClient {
  send(data: string): void;
}

/** One authenticated live socket: every hub message, the client's requests and the event streams it follows. */
export function liveSocket(h: Heart) {
  let unsubscribe: (() => void) | null = null;
  const following = new Map<string, () => void>();
  const write = (ws: LiveClient, message: ServerMessage) => ws.send(JSON.stringify(message));
  const fail = (ws: LiveClient, err: unknown) => {
    const why = err instanceof Error ? err.message : String(err);
    ws.send(JSON.stringify({ type: "error", message: why }));
  };
  const follow = (ws: LiveClient, slug: string, after: number) => {
    const { slug: project } = h.projects.get(slug);
    following.get(project)?.();
    following.set(
      project,
      followEvents({
        log: h.events,
        project,
        after,
        send: (events, next) => write(ws, { type: "events", project, events, next }),
        failed: (e) => {
          const why = e instanceof Error ? e.message : String(e);
          console.error(maskSecrets(`event stream of ${project} ended: ${why}`));
        },
      }),
    );
  };
  return {
    onOpen: (_e: unknown, ws: LiveClient) => {
      unsubscribe = h.hub.subscribe("*", (msg) => write(ws, msg));
    },
    onMessage: async (e: { data: unknown }, ws: LiveClient) => {
      let raw: unknown;
      try {
        raw = JSON.parse(String(e.data));
      } catch {
        return fail(ws, "invalid message");
      }
      const parsed = ClientMessage.safeParse(raw);
      if (!parsed.success) return fail(ws, "invalid message");
      const m = parsed.data;
      try {
        if (m.type === "chat.send") await h.chat(m.sessionId, m.text);
        if (m.type === "command")
          write(ws, {
            type: "notification",
            event: "head.question",
            level: "passive",
            title: m.command,
            body: await h.command(m.project, m.command, m.arg),
          });
        if (m.type === "session.interrupt") await h.sessions.interrupt(m.sessionId);
        if (m.type === "session.switch_model") h.switchModel(m.sessionId, m.runtime, m.tier);
        if (m.type === "events.subscribe") follow(ws, m.project, m.after);
      } catch (err) {
        fail(ws, err);
      }
    },
    onClose: () => {
      unsubscribe?.();
      for (const stop of following.values()) stop();
      following.clear();
    },
  };
}

/** The heart's operator shadow (`h.operatorShadow`), when it has one: partial fake hearts do not. */
function operatorShadowOf(h: Heart): Pick<OperatorShadow, "view" | "modes"> | undefined {
  const shadow = (h as unknown as { operatorShadow?: Pick<OperatorShadow, "view" | "modes"> }).operatorShadow;
  return shadow && typeof shadow.view === "function" && typeof shadow.modes === "function"
    ? shadow
    : undefined;
}

export function createApp(d: AppDeps) {
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const h = d.heart;

  const authed = (c: Context) => d.authDisabled || d.passkeys.valid(getCookie(c, COOKIE));
  const elevated = (c: Context) => d.authDisabled || d.passkeys.elevated(getCookie(c, COOKIE));

  // ---------- auth (open) ----------
  app.get("/api/auth/status", (c) =>
    c.json({ authenticated: authed(c), elevated: elevated(c), hasDevices: d.passkeys.hasDevices() }),
  );
  app.post("/api/auth/register/options", async (c) => {
    const body = await c.req.json<{ pairingCode?: string }>().catch(() => ({ pairingCode: undefined }));
    return c.json(await d.passkeys.registrationOptions(origin(c).rpID, body.pairingCode, authed(c)));
  });
  app.post("/api/auth/register", async (c) => {
    const body = await c.req.json<{ response: never; device: string }>();
    const { origin: o, rpID } = origin(c);
    const token = await d.passkeys.register(body.response, o, rpID, body.device ?? "device");
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      secure: o.startsWith("https"),
      sameSite: "Strict",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return c.json({ ok: true });
  });
  app.post("/api/auth/login/options", async (c) =>
    c.json(await d.passkeys.authenticationOptions(origin(c).rpID)),
  );
  app.post("/api/auth/login", async (c) => {
    const body = await c.req.json<{ response: never }>();
    const { origin: o, rpID } = origin(c);
    const current = getCookie(c, COOKIE);
    const token = await d.passkeys.authenticate(
      body.response,
      o,
      rpID,
      d.passkeys.valid(current) ? current : undefined,
    );
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      secure: o.startsWith("https"),
      sameSite: "Strict",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
    return c.json({ ok: true });
  });

  // ---------- everything else requires a passkey session ----------
  app.use("/api/*", async (c, next) => {
    if (c.req.path.startsWith("/api/auth/")) return next();
    // The local CLI (ADR 0022) and the watchdog's health check (ADR 0041): the CLI token, on a request made on
    // this Mac, never through a proxy. Nothing else.
    if (c.req.path.startsWith("/api/cli/") || c.req.path === "/api/health") {
      const proxied = c.req.header("x-forwarded-for") ?? c.req.header("x-forwarded-host");
      if (!d.cliToken || proxied || !bearerMatches(d.cliToken, c.req.header("authorization")))
        return c.json({ error: "unauthenticated" }, 401);
      return next();
    }
    if (!authed(c)) return c.json({ error: "unauthenticated" }, 401);
    return next();
  });
  const deny = (c: Context) => c.json({ error: "confirm with Face ID / Touch ID", elevation: true }, 403);
  const requireElevation = (c: Context) => (elevated(c) ? null : deny(c));

  /** Counts a user's tap for the flow metrics. A failure is logged: it never fails what the user did. */
  const tapped = (project: string, card: string, tap: UserTap) => {
    try {
      h.digest.recordTap(project, card, tap);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      console.error(maskSecrets(`flow metrics: could not record the ${tap} on ${project}/${card}: ${why}`));
    }
  };

  /**
   * Hands a chat message to the heart without waiting for the agent's turn. Resolves with why the heart refused
   * it, when it does so at once, and with null otherwise; a failure after that is logged and notified.
   */
  const deliver = (sessionId: string, text: string) =>
    new Promise<string | null>((resolve) => {
      let answered = false;
      h.chat(sessionId, text).then(
        () => resolve(null),
        (e: unknown) => {
          const why = e instanceof Error ? e.message : String(e);
          if (answered) void reportUndelivered(sessionId, why);
          resolve(why);
        },
      );
      // Runs after the promise jobs: a refusal that needs no I/O has arrived by then.
      setImmediate(() => {
        answered = true;
        resolve(null);
      });
    });
  const reportUndelivered = async (sessionId: string, why: string) => {
    const message = maskSecrets(`chat message to session ${sessionId} failed: ${why}`);
    console.error(message);
    try {
      await h.notifier.emit("heart.problem", "Problem in chat", message.slice(0, 300));
    } catch (e) {
      console.error(`could not notify the chat failure: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // The watchdog's health contract (packages/shared/src/health.ts).
  app.get("/api/health", async (c) => c.json(await h.health()));

  app.get("/api/state", async (c) => {
    // Why nothing runs although a card is Ready, from the heart's own scheduler state, per project (UI-49).
    const idleReasons = Object.fromEntries(
      h.projects.list().map((p) => {
        const cards = h.cardStatuses(p.slug);
        // Only a project with a Ready card needs the scheduler's state read.
        if (!cards.includes("ready")) return [p.slug, null];
        const window = h.economy.snapshot().session;
        return [
          p.slug,
          idleReason({
            cards,
            running: h.sessions.list(p.slug).some((s) => s.kind === "fang" && s.state === "running"),
            offline: h.connectivity.isOffline(),
            updating: h.updater.holding(),
            eat: { ...h.economy.eatState(p.slug), hungry: h.economy.hungry(p.slug) },
            window: {
              label: windowLabel(window.minutes),
              usedPct: window.usedPct,
              resetsAt: window.resetsAt,
            },
          }),
        ];
      }),
    );
    return c.json({
      idleReasons,
      brainVersion: h.brainVersion(),
      projects: h.projects.list().map((p) => ({
        ...p,
        status: projectStatus({ cards: h.cardStatuses(p.slug), sessions: h.sessions.list(p.slug) }),
      })),
      usage: h.usage.all(),
      usageForecast: h.usage.all().flatMap((u) => h.usage.forecasts(u.runtime)),
      usageForecastNote: USAGE_FORECAST_NOTE,
      feastRuntime: h.economy.runtime(),
      unread: h.notifier.unread(),
      approvals: h.runner.pendingApprovals(),
      pendingActions: h.listPendingActions(),
      // lick all interviews waiting for a question only the user can answer (ADR 0030): the header counts them.
      interviewsWaiting: h.interviews.waitingCount(),
      leases: h.leases(),
      settings: { commands: d.settings.get().commands, runtimes: d.settings.get().runtimes },
    });
  });

  // Whether boros reaches the internet (FIX-77): the apps show "offline since HH:MM" while it does not.
  app.get("/api/connectivity", (c) =>
    c.json(
      h.connectivityState?.() ?? {
        offlineSince: null,
        offlineSinceClock: null,
        heldCards: 0,
        queuedWrites: 0,
      },
    ),
  );

  // Card storage migrations under way, with their failures (FIX-48).
  app.get("/api/migrations", (c) => c.json(h.cardMigrations()));

  app.get("/api/setup", async (c) => c.json(d.setup ? await d.setup() : []));

  // Answered from the cache, never waiting on GitHub once the project was listed (FIX-59).
  app.get("/api/projects/:slug/cards", async (c) =>
    c.json(await h.boardView(h.projects.get(c.req.param("slug")))),
  );
  // The project's Ready cards in selection order (HEART-120).
  app.get("/api/projects/:slug/queue", async (c) => {
    const lines = await h.cardQueue(h.projects.get(c.req.param("slug")));
    return c.json(lines.map(({ title: _title, ...entry }): QueueEntry => entry));
  });
  app.get("/api/prey", async (c) => c.json(await h.prey.overview(h.projects.list())));

  // What each card's agent attempt is doing now, as the session supervision sees it (HEART-124).
  app.get("/api/projects/:slug/attempts", (c) => {
    const sessions = h.sessions.list(c.req.param("slug"));
    return c.json(cardAttempts(sessions, (id) => h.sessions.attemptState(id)));
  });
  app.get("/api/sessions", (c) => {
    const project = c.req.query("project");
    return c.json(h.sessions.list(project === undefined ? null : project === "" ? null : project));
  });
  // An analysis chat's report travels on the message that announces it (HEART-83). A partial fake heart has no
  // analyses: its chats carry no report.
  // The report text is masked as transcripts are (decision 47). The setting is read only when there is a report to
  // mask, so a chat without one never depends on it; a failed read fails the request, never sends the text unmasked.
  const maskedReview = (r: ReviewState): ReviewState =>
    d.settings.get().transcripts.maskSecrets ? maskReview(r, maskSecrets) : r;
  const reviewOf = (id: string) => {
    if (typeof h.reviewOf !== "function") return null;
    recoverInterrupted(h, id);
    return h.reviewOf(id);
  };
  app.get("/api/sessions/:id/messages", (c) => {
    const id = c.req.param("id");
    const held = reviewOf(id);
    return c.json(withReview(h.sessions.messages(id), held && maskedReview(held)));
  });
  app.post("/api/head", async (c) => {
    const body = z.object({ project: z.string().nullable() }).parse(await c.req.json());
    return c.json(h.head(body.project));
  });
  // Several head chats per project (ADR 0027).
  const chatFailed = (c: Context, e: unknown) =>
    c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  app.get("/api/projects/:slug/chats", (c) => {
    const slug = c.req.param("slug");
    const open = new Set(h.sessions.chats.open(slug).map((x) => x.sessionId));
    const all = h.sessions
      .list(slug)
      // An operator's session is stored as a head but is no chat of the user's (boros#793).
      .filter((s) => s.kind === "head" && s.role !== "operator")
      .filter((s) => (c.req.query("archived") === "1" ? !open.has(s.id) : open.has(s.id)));
    return c.json(all);
  });
  app.post("/api/projects/:slug/chats", async (c) => {
    const body = CreateChatRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "title must be 1 to 120 characters" }, 400);
    try {
      return c.json(h.createChat(c.req.param("slug"), body.data.title));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  // Analyses (HEART-83): start one, or read what the last one of a type measurably cost.
  const StartAnalysisRequest = z.strictObject({ type: AnalysisType, mode: ChatMode.optional() });
  app.post("/api/projects/:slug/analyses", async (c) => {
    const body = StartAnalysisRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "an analysis takes { type, mode? }" }, 400);
    try {
      return c.json(requestAnalysis(h, c.req.param("slug"), body.data.type, body.data.mode));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  // The analysis types the heart knows: one file each in brain/analyses, so a new type shows without a code change.
  app.get("/api/analyses/types", (c) => c.json({ types: analysisTypes(h.d.paths.brain) }));
  // The backlog review API (HEART-83): a review is an analysis of the project, the backlog's by default.
  app.post("/api/projects/:slug/reviews", async (c) => {
    const body = StartReviewRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "a review takes { type? }, a lower-case slug" }, 400);
    try {
      return c.json(requestAnalysis(h, c.req.param("slug"), body.data.type));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.get("/api/projects/:slug/reviews/last", (c) => {
    // Read from where reviews are stored: the session list is capped, so it can hide an older saved review.
    const slug = c.req.param("slug");
    const rows = h.d.db.all<{ key: string }>(
      "SELECT key FROM kv WHERE substr(key, 1, 16) = 'analysis.review.'",
    );
    const chats = rows
      .flatMap(({ key }) => {
        const id = key.slice("analysis.review.".length);
        const review = h.analyses.chat(id)?.project === slug ? reviewOf(id) : null;
        return review ? [{ chat: id, review }] : [];
      })
      .sort((a, b) => b.review.at.localeCompare(a.review.at));
    const last = chats[0];
    if (!last) return c.json({ error: "this project has no review yet" }, 404);
    return c.json({ chat: last.chat, review: maskedReview(last.review) });
  });
  // Apply or skip the proposals of an analysis chat's report (ADR 0111). 409: the report was replaced by a newer
  // analysis, or nothing could run (each proposal's state says why); the answer carries the report either way.
  const reviewAction = (verb: "apply" | "skip") => async (c: Context) => {
    const id = c.req.param("id") ?? "";
    const body = ReviewFindingsRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success)
      return c.json({ error: "a request takes { findings: number[], proposal?, at? }" }, 400);
    if (!reviewOf(id)) return c.json({ error: "this chat has no analysis report" }, 404);
    try {
      const run =
        verb === "apply"
          ? await applyProposals(h, id, { ...body.data, asked: true })
          : skipProposals(h, id, body.data);
      const answer = {
        review: maskedReview(run.review),
        outcomes: run.outcomes.map((o) => ({
          ...o,
          ...(o.why ? { why: d.settings.get().transcripts.maskSecrets ? maskSecrets(o.why) : o.why } : {}),
        })),
      };
      if (run.replaced) return c.json({ ...answer, error: run.replaced }, 409);
      if (run.outcomes.length > 0 && run.outcomes.every((o) => o.refused))
        return c.json({ ...answer, error: run.outcomes.map((o) => o.why).join("; ") }, 409);
      return c.json(answer);
    } catch (e) {
      return chatFailed(c, e);
    }
  };
  app.post("/api/chats/:id/review/apply", reviewAction("apply"));
  app.post("/api/chats/:id/review/skip", reviewAction("skip"));
  app.get("/api/projects/:slug/analyses/:type/last", (c) => {
    const parsed = AnalysisType.safeParse(c.req.param("type"));
    if (!parsed.success)
      return c.json({ error: "the analysis type is a lower-case slug such as backlog" }, 400);
    const last = h.lastAnalysis(c.req.param("slug"), parsed.data);
    return c.json({ last, reply: lastCostText(parsed.data, last) });
  });
  app.post("/api/projects/:slug/chats/boros", (c) => {
    try {
      return c.json(h.newBorosHead(c.req.param("slug")));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/projects/:slug/cards/:id/chat", async (c) => {
    const body = z
      .object({ message: z.string().min(1).max(20_000).optional() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "message must not be empty" }, 400);
    try {
      const slug = c.req.param("slug");
      const card = await h.cardRefId(slug, c.req.param("id"));
      return c.json(await h.openCardChat(slug, card, body.data.message));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  // Ideas: quick captures kept apart from cards; the device's id makes a resend harmless (ADR 0100). A device drops
  // a capture the heart refuses (4xx) and keeps one it could not store (500), so each answer says which it was.
  const ideaProject = (c: Context): string | null => {
    const slug = c.req.param("slug");
    return h.projects.list().find((p) => p.slug === slug)?.slug ?? null;
  };
  const noProject = (c: Context) => c.json({ error: "unknown project" }, 404);
  const ideaFailed = (c: Context, e: unknown, what: string) => {
    h.problem(e, what);
    return c.json({ error: `${what} failed` }, 500);
  };
  app.get("/api/projects/:slug/ideas", (c) => {
    const slug = ideaProject(c);
    return slug ? c.json(h.ideas.open(slug)) : noProject(c);
  });
  app.post("/api/projects/:slug/ideas", async (c) => {
    const body = CreateIdeaRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "an idea needs an id and non-empty text" }, 400);
    try {
      const slug = ideaProject(c);
      if (!slug) return noProject(c);
      const idea = h.ideas.create(slug, body.data.id, maskSecrets(body.data.text));
      if (idea.project !== slug) return c.json({ error: "this idea id belongs to another project" }, 409);
      return c.json(idea);
    } catch (e) {
      return ideaFailed(c, e, "storing an idea");
    }
  });
  app.delete("/api/projects/:slug/ideas/:id", (c) => {
    const id = IdeaId.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "invalid idea id" }, 400);
    try {
      const slug = ideaProject(c);
      if (!slug) return noProject(c);
      return h.ideas.delete(slug, id.data) ? c.json({ ok: true }) : c.json({ error: "no such idea" }, 404);
    } catch (e) {
      return ideaFailed(c, e, "deleting an idea");
    }
  });
  // Interview: a new free chat opens with the idea's text, and the idea leaves the column.
  app.post("/api/projects/:slug/ideas/:id/interview", (c) => {
    const id = IdeaId.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "invalid idea id" }, 400);
    try {
      const slug = ideaProject(c);
      if (!slug) return noProject(c);
      const idea = h.ideas.get(id.data);
      if (!idea || idea.project !== slug || idea.status !== "open")
        return c.json({ error: "no such open idea" }, 404);
      const session = interviewIdea(h, slug, idea);
      return c.json({ session, idea: h.ideas.get(idea.id) });
    } catch (e) {
      return ideaFailed(c, e, "opening an idea's chat");
    }
  });
  // lick all: the project's interview queue (ADR 0030).
  app.get("/api/projects/:slug/interviews", (c) => c.json(h.interviews.view(c.req.param("slug"))));
  app.post("/api/projects/:slug/interviews", async (c) => {
    const body = StartInterviewsRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "lane must be near-term or long-term" }, 400);
    try {
      const slug = h.projects.get(c.req.param("slug")).slug;
      return c.json({ reply: await h.command(slug, "lick", `all ${body.data.lane ?? "near-term"}`) });
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/projects/:slug/interviews/stop", async (c) => {
    try {
      return c.json({ reply: await h.command(h.projects.get(c.req.param("slug")).slug, "lick", "stop") });
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/projects/:slug/interviews/mode", async (c) => {
    const body = SetChatModeRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "mode must be manual or autonomous" }, 400);
    try {
      h.interviews.setMode(c.req.param("slug"), body.data.mode);
      return c.json(h.interviews.view(c.req.param("slug")));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/projects/:slug/interviews/:card/:verb", async (c) => {
    const verb = c.req.param("verb");
    if (verb !== "skip" && verb !== "drop") return c.json({ error: "skip or drop" }, 404);
    try {
      const card = await h.cardRefId(c.req.param("slug"), c.req.param("card"));
      if (verb === "skip") h.interviews.skip(c.req.param("slug"), card);
      else h.interviews.drop(c.req.param("slug"), card);
      return c.json(h.interviews.view(c.req.param("slug")));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/chats/:id/rename", async (c) => {
    const body = RenameChatRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "title must be 1 to 120 characters" }, 400);
    try {
      return c.json(h.renameChat(c.req.param("id"), body.data.title));
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/chats/:id/archive", (c) => {
    try {
      return c.json(h.archiveChat(c.req.param("id")) ?? null);
    } catch (e) {
      return chatFailed(c, e);
    }
  });
  app.post("/api/chat", async (c) => {
    const body = z.object({ sessionId: z.string(), text: z.string().min(1) }).parse(await c.req.json());
    if (!h.sessions.get(body.sessionId)) return c.json({ error: "unknown session" }, 404);
    const refusal = await deliver(body.sessionId, body.text);
    return refusal === null ? c.json({ ok: true }) : c.json({ error: refusal }, 400);
  });
  app.post("/api/sessions/:id/interrupt", async (c) => {
    await h.sessions.interrupt(c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/sessions/:id/model", async (c) => {
    const body = z.object({ runtime: RuntimeId, tier: Tier }).parse(await c.req.json());
    return c.json(h.switchModel(c.req.param("id"), body.runtime, body.tier));
  });

  // Who answers a head chat's questions: the user (manual) or the judge (autonomous).
  app.post("/api/sessions/:id/mode", async (c) => {
    const body = SetChatModeRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "mode must be manual or autonomous" }, 400);
    if (!h.sessions.get(c.req.param("id"))) return c.json({ error: "unknown session" }, 404);
    try {
      return c.json(h.setChatMode(c.req.param("id"), body.data.mode));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  // A bite says whether it started, was refused or was deferred (FIX-69); other commands answer with their reply.
  const commandReply = async (
    project: string | null,
    command: Parameters<Heart["command"]>[1],
    arg: string | undefined,
  ): Promise<CommandReply> => {
    if (command !== "bite" || project === null) return { reply: await h.command(project, command, arg) };
    const bite = await h.bite(project, arg);
    return { reply: bite.text, bite };
  };
  app.post("/api/command", async (c) => {
    const body = z
      .object({ project: z.string().nullable(), command: Command, arg: z.string().optional() })
      .parse(await c.req.json());
    if (body.command === "shed" && !elevated(c)) return deny(c);
    return c.json(await commandReply(body.project, body.command, body.arg));
  });

  // ---------- local CLI (ADR 0022): commands and messages, never a tap or Face ID ----------
  const CliCommand = z.enum(["bite", "eat", "bask", "rattle", "lick"]);
  const cliFailed = (c: Context, e: unknown) =>
    c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  app.post("/api/cli/command", async (c) => {
    const body = z
      .object({ project: z.string().min(1), command: CliCommand, arg: z.string().min(1).optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "commands: bite, eat, bask, rattle, lick" }, 400);
    try {
      return c.json(await commandReply(body.data.project, body.data.command, body.data.arg));
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  // Starts an analysis (HEART-83) and says what the last one of its type measurably cost.
  app.post("/api/cli/analyze", async (c) => {
    const body = z
      .object({ project: z.string().min(1), type: AnalysisType })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "analyze takes a project and a type" }, 400);
    try {
      return c.json(requestAnalysis(h, body.data.project, body.data.type));
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  // Ends every quota pause of a project at once (principle 5): its paused cards and a paused eat resume.
  app.post("/api/cli/resume", async (c) => {
    const body = z.object({ project: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "resume needs a project" }, 400);
    try {
      return c.json({ reply: await h.resumeQuota(body.data.project) });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  // Switches self-consumption off or on (boros#1204): the heart reads the mode again at its next tick.
  app.post("/api/cli/self-consumption", async (c) => {
    const body = z
      .object({ mode: SelfConsumptionMode, reason: z.string().trim().min(1).max(2_000).optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "self-consumption takes { mode: on | off, reason? }" }, 400);
    try {
      return c.json({ reply: await h.switchSelfConsumption(body.data.mode, body.data.reason) });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  // Runs the head inspector's read-only tools for the CLI (ADR 0049): the same handlers heads use, nothing written.
  // Without a tool it lists every registered tool with the arguments its input schema takes.
  app.post("/api/cli/inspect", async (c) => {
    const body = z
      .object({
        tool: z.string().min(1).optional(),
        args: z.unknown().optional(),
        project: z.string().min(1).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "inspect takes { tool?, args?, project? }" }, 400);
    const tools = h.inspectorTools(body.data.project ?? null);
    if (body.data.tool === undefined)
      return c.json({
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          arguments: z.toJSONSchema(t.input, { io: "input", unrepresentable: "any" }).properties ?? {},
        })),
      });
    const tool = tools.find((t) => t.name === body.data.tool);
    if (!tool) return c.json({ error: `unknown inspector tool: ${maskSecrets(body.data.tool)}` }, 400);
    const args = tool.input.safeParse(body.data.args ?? {});
    if (!args.success)
      return c.json(
        {
          error: maskSecrets(
            `invalid arguments for ${tool.name}: ${args.error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ")}`,
          ),
        },
        400,
      );
    try {
      return c.json({ output: await tool.handler(args.data) });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/say", async (c) => {
    const body = z
      .object({ project: z.string().min(1).nullable(), text: z.string().min(1).max(20_000) })
      .parse(await c.req.json());
    try {
      const head = h.head(body.project);
      const before = h.sessions.messages(head.id).length;
      await h.chat(head.id, body.text);
      const said = h.sessions
        .messages(head.id)
        .slice(before)
        .filter((m) => m.role === "assistant" || m.role === "system")
        .map((m) => m.text);
      return c.json({ reply: said.join("\n\n") });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/reply", async (c) => {
    const body = z
      .object({ project: z.string().min(1), card: z.string().min(1), text: z.string().min(1).max(20_000) })
      .parse(await c.req.json());
    let card: string;
    try {
      card = await h.cardRefId(body.project, body.card);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
    const fang = h.sessions
      .list(body.project)
      .find((s) => (s.kind === "fang" || s.kind === "rescue") && s.cardId === card && s.state !== "ended");
    if (!fang) return c.json({ error: `${card} has no open fang chat` }, 404);
    try {
      await h.chat(fang.id, body.text);
      return c.json({ ok: true });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  // Pins a card's model, or removes the pin with `model: null` (UI-52): what the UI's routes do, for the CLI.
  app.post("/api/cli/model", async (c) => {
    const body = z
      .object({
        project: z.string().min(1),
        card: z.string().min(1),
        model: SetModelOverrideRequest.nullable(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "model needs a project, a card and a model (or null)" }, 400);
    try {
      const { project, model } = body.data;
      const card = await h.cardRefId(project, body.data.card);
      const done = await h.setModelOverride(project, card, model);
      return c.json({
        reply:
          done.inUse === "default"
            ? `${card} has no model pin: the routing matrix decides.`
            : `${card} is pinned to ${done.inUse.model} on ${done.inUse.runtime}${done.inUse.effort ? ` (${done.inUse.effort})` : ""}.`,
      });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/retry", async (c) => {
    const body = z
      .object({ project: z.string().min(1), card: z.string().min(1), reason: RetryReason.optional() })
      .parse(await c.req.json());
    try {
      await h.retryCard(body.project, body.card, body.reason ?? "Retried from the CLI.");
      tapped(body.project, body.card, "retry");
      return c.json({ ok: true });
    } catch (e) {
      return cliFailed(c, e);
    }
  });

  // Decision ledger (ADR 0025), for the CLI: list, accept and swap print what changed.
  const DecisionId = z.string().regex(/^D-\d+$/, "a decision id such as D-12");
  app.post("/api/cli/decisions", async (c) => {
    const body = z
      .object({ project: z.string().min(1), card: z.string().min(1).optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "usage: boros decisions <project> [card]" }, 400);
    try {
      const { project } = body.data;
      const card = body.data.card === undefined ? undefined : await h.cardRefId(project, body.data.card);
      return c.json({ reply: decisionLines(h.decisions.list(project, card)) });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/decisions/accept", async (c) => {
    const body = z.object({ id: DecisionId }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "usage: boros decisions accept <id>" }, 400);
    try {
      const d = h.decisions.accept(body.data.id);
      return c.json({ reply: `${d.id} accepted: ${d.choice}` });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/decisions/swap", async (c) => {
    const body = z
      .object({ id: DecisionId, option: SwapDecisionRequest.shape.option })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "usage: boros decisions swap <id> [option]" }, 400);
    try {
      const r = await h.decisions.swap(body.data.id, body.data.option);
      return c.json({
        reply: `${r.old.id} swapped for ${r.replacement.id}: ${r.replacement.choice}\nBacklog card ${r.card.id} implements it.`,
      });
    } catch (e) {
      return cliFailed(c, e);
    }
  });

  // Digest (ADR 0026), for the CLI: reading it counts as opening it; accept, swap, undo and acknowledge its items.
  const DigestItemId = z.coerce.number().int().positive();
  const DigestAct = z.object({
    project: z.string().min(1),
    item: DigestItemId,
    verb: z.enum(["accept", "swap", "undo", "acknowledge"]),
    option: z.string().trim().min(1).max(500).optional(),
  });
  app.post("/api/cli/digest", async (c) => {
    const body = z.object({ project: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "usage: boros digest <project>" }, 400);
    try {
      return c.json({ reply: digestText(await h.digestOf(body.data.project, true)) });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/digest/act", async (c) => {
    const body = DigestAct.safeParse(await c.req.json().catch(() => null));
    if (!body.success)
      return c.json({ error: "usage: boros digest <project> accept|swap|undo|ack <item> [option]" }, 400);
    try {
      const { project, item, verb, option } = body.data;
      return c.json({ reply: await h.digestAct(project, item, verb, option) });
    } catch (e) {
      return cliFailed(c, e);
    }
  });
  app.post("/api/cli/digest/ack", async (c) => {
    const body = z
      .object({ project: z.string().min(1) })
      .and(AcknowledgeDigestRequest)
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "usage: boros digest <project> ack <item…|all>" }, 400);
    try {
      const done = h.acknowledgeDigest(body.data.project, body.data.items);
      return c.json({ reply: `Acknowledged ${done.length} item(s).` });
    } catch (e) {
      return cliFailed(c, e);
    }
  });

  // Head memory: items the head keeps (global and per project), edited from the app and the CLI.
  const MemoryScopeParam = z.string().regex(/^(global|project:[A-Za-z0-9][A-Za-z0-9._-]*)$/);
  const MemoryPut = z.strictObject({
    description: z.string().trim().min(1).max(300),
    type: MemoryType,
    body: z.string().trim().min(1).max(4_000),
  });
  const memoryRoutes = (
    prefix: string,
    origin: string,
    fail: (c: Context, e: unknown) => ReturnType<Context["json"]>,
  ) => {
    app.get(prefix, (c) => c.json(h.memoryList()));
    app.put(`${prefix}/:scope/:name`, async (c) => {
      const scope = MemoryScopeParam.safeParse(c.req.param("scope"));
      const name = MemoryName.safeParse(c.req.param("name"));
      const body = MemoryPut.safeParse(await c.req.json().catch(() => null));
      if (!scope.success || !name.success || !body.success)
        return c.json(
          { error: "usage: scope global or project:<slug>, a lower-case name, description, type, body" },
          400,
        );
      try {
        return c.json({ reply: h.memoryPut(scope.data, { name: name.data, ...body.data }, origin) });
      } catch (e) {
        return fail(c, e);
      }
    });
    app.delete(`${prefix}/:scope/:name`, (c) => {
      const scope = MemoryScopeParam.safeParse(c.req.param("scope"));
      const name = MemoryName.safeParse(c.req.param("name"));
      if (!scope.success || !name.success) return c.json({ error: "invalid scope or name" }, 400);
      try {
        return c.json({ reply: h.memoryDelete(scope.data, name.data, origin) });
      } catch (e) {
        return fail(c, e);
      }
    });
  };
  memoryRoutes("/api/cli/memory", "the CLI", cliFailed);
  memoryRoutes("/api/memory", "the app", (c, e) =>
    c.json({ error: e instanceof Error ? e.message : String(e) }, 400),
  );

  // Digest in the app: auditing is a card action, a passkey session's tap is enough (ADR 0026).
  app.get("/api/projects/:slug/digest", async (c) => {
    try {
      return c.json(await h.digestOf(c.req.param("slug"), c.req.query("open") === "1"));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
  });
  app.post("/api/projects/:slug/digest/items/:item/:verb", async (c) => {
    try {
      const raw = await c.req.text();
      const body = DigestAct.parse({
        project: c.req.param("slug"),
        item: c.req.param("item"),
        verb: c.req.param("verb"),
        ...(raw ? z.object({ option: z.string().optional() }).parse(JSON.parse(raw)) : {}),
      });
      return c.json({ reply: await h.digestAct(body.project, body.item, body.verb, body.option) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });
  app.post("/api/projects/:slug/digest/ack", async (c) => {
    try {
      const body = AcknowledgeDigestRequest.parse(await c.req.json());
      return c.json({ acknowledged: h.acknowledgeDigest(c.req.param("slug"), body.items) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  // Batch accept (HEART-147): every named item must be an open decision item, or nothing changes.
  app.post("/api/projects/:slug/digest/accept", async (c) => {
    try {
      const body = AcceptDigestRequest.parse(await c.req.json());
      return c.json({ accepted: await h.acceptDigest(c.req.param("slug"), body.items) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  // The sweep ledger in the digest (HEART-126): promote an open item to a card, or drop it; both are undo log entries.
  app.post("/api/projects/:slug/sweep/:item/promote", async (c) => {
    try {
      const item = z.coerce.number().int().positive().parse(c.req.param("item"));
      return c.json({ reply: await h.promoteSweepItem(c.req.param("slug"), item) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });
  app.post("/api/projects/:slug/sweep/:item/drop", async (c) => {
    try {
      const item = z.coerce.number().int().positive().parse(c.req.param("item"));
      const body = DropSweepItemRequest.parse(await c.req.json());
      return c.json({ reply: h.dropSweepItem(c.req.param("slug"), item, body.reason) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  // The usage screen (UI-13): the ledger, the quota forecast and what merged cards cost over a period.
  app.get("/api/usage", (c) => {
    const range = UsageRange.safeParse(c.req.query("range") ?? DEFAULT_USAGE_RANGE);
    if (!range.success) return c.json({ error: `range must be one of ${USAGE_RANGES.join(", ")}` }, 400);
    return c.json(h.usageMetrics.read(range.data));
  });

  app.get("/api/usage/cards/:project/:card", (c) => {
    const project = c.req.param("project");
    const card = c.req.param("card");
    const found = h.sessions.ledger.cardCost(project, card);
    return c.json({
      project,
      card,
      phases: PHASES.flatMap((phase) => {
        const cost = found[phase];
        return cost ? [{ phase, ...cost }] : [];
      }),
    });
  });

  // Flow metrics (HEART-101): the same numbers the digest shows.
  app.get("/api/projects/:slug/metrics", (c) => {
    let slug: string;
    try {
      slug = h.projects.get(c.req.param("slug")).slug;
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
    return c.json(h.digest.flow(slug));
  });

  // Actual model performance (boros#1282): what each model did in a role and risk, from the event history.
  app.get("/api/projects/:slug/model-performance", (c) => {
    let slug: string;
    try {
      slug = h.projects.get(c.req.param("slug")).slug;
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
    const read = readModelPerformance(h.d.db, slug, c.req.query(), new Date());
    return read.ok ? c.json(read.body) : c.json({ error: read.error }, 400);
  });

  // boros's SLOs (boros#1200): the report the error budget policy reads (boros#1199), for the UI.
  app.get("/api/slo", async (c) => {
    const report = await h.sloReport();
    return report ? c.json(report) : c.json({ error: "the SLO report could not be computed yet" }, 503);
  });

  // Run summaries (UI-35): what an eat or a lick all did, shown once when it ends.
  const RunId = z.coerce.number().int().positive();
  app.get("/api/runs/unseen", (c) => c.json(h.runs.unseen()));
  app.get("/api/projects/:slug/runs/:id/summary", async (c) => {
    const id = RunId.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "a run id is a positive number" }, 400);
    try {
      const summary = await h.runs.summary(c.req.param("slug"), id.data);
      return summary ? c.json(summary) : c.json({ error: "no such ended run" }, 404);
    } catch (e) {
      return c.json(
        { error: `could not read the run summary: ${e instanceof Error ? e.message : String(e)}` },
        500,
      );
    }
  });
  app.post("/api/projects/:slug/runs/:id/seen", (c) => {
    const id = RunId.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "a run id is a positive number" }, 400);
    return h.runs.markSeen(c.req.param("slug"), id.data)
      ? c.json({ ok: true })
      : c.json({ error: "no such ended run" }, 404);
  });

  // Decision ledger in the app: accepting and swapping are card actions, a tap is enough.
  app.get("/api/projects/:slug/decisions", async (c) => {
    try {
      const slug = c.req.param("slug");
      const ref = c.req.query("card");
      return c.json(h.decisions.list(slug, ref ? await h.cardRefId(slug, ref) : undefined));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
  });
  app.post("/api/decisions/:id/accept", (c) => {
    try {
      return c.json(h.decisions.accept(c.req.param("id")));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });
  app.post("/api/decisions/:id/swap", async (c) => {
    try {
      const raw = await c.req.text();
      const body = SwapDecisionRequest.parse(raw ? JSON.parse(raw) : {});
      const r = await h.decisions.swap(c.req.param("id"), body.option);
      return c.json({ old: r.old, replacement: r.replacement, card: r.card.id });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  /**
   * The id of the card a request names by its id, `#12`, `repo#12` or an old `AREA-N` id (boros#891), or a 404 that
   * says why it names none (unknown, or a bare `#12` two repositories have).
   */
  const cardIdOr404 = async (c: Context, project: string, ref: string): Promise<string | Response> => {
    try {
      return await h.cardRefId(project, ref);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
  };
  app.get("/api/cards/:project/:id", async (c) => {
    const { project, id: ref } = c.req.param();
    const id = await cardIdOr404(c, project, ref);
    if (typeof id !== "string") return id;
    const details = await h.cardDetails(project, id);
    return details ? c.json(details) : c.json({ error: `${project} has no card ${id}` }, 404);
  });

  // A card's attempts, newest first (HEART-146): the CardHistory schema.
  app.get("/api/cards/:project/:id/history", async (c) => {
    const { project, id } = c.req.param();
    const found = h.projects.list().find((p) => p.slug === project);
    if (!found) return c.json({ error: `there is no project ${project}, so no card ${id}` }, 404);
    const card = await cardIdOr404(c, project, id);
    if (typeof card !== "string") return card;
    const history = await h.cardHistory(found, card);
    return history ? c.json(history) : c.json({ error: `${project} has no card ${id}` }, 404);
  });

  // A card's timeline (ADR 0072): its phases by attempt, derived when read; the CardTimeline schema.
  app.get("/api/cards/:project/:id/timeline", async (c) => {
    const { project, id } = c.req.param();
    const found = h.projects.list().find((p) => p.slug === project);
    if (!found) return c.json({ error: `there is no project ${project}, so no card ${id}` }, 404);
    const card = await cardIdOr404(c, project, id);
    if (typeof card !== "string") return card;
    if (!h.cachedCard(project, card)) await h.boardCards(found);
    if (!h.cachedCard(project, card)) return c.json({ error: `${project} has no card ${id}` }, 404);
    return c.json(cardTimeline(h.d.db, project, card));
  });

  // A card's story (ADR 0088): the one read model of its attempts, phases, stops, findings, merge and follow-ups,
  // projected from the event log by a consumer; the CardStory schema.
  app.get("/api/cards/:project/:id/story", async (c) => {
    const { project, id } = c.req.param();
    const found = h.projects.list().find((p) => p.slug === project);
    if (!found) return c.json({ error: `there is no project ${project}, so no card ${id}` }, 404);
    const card = await cardIdOr404(c, project, id);
    if (typeof card !== "string") return card;
    if (!h.cachedCard(project, card)) await h.boardCards(found);
    if (!h.cachedCard(project, card)) return c.json({ error: `${project} has no card ${id}` }, 404);
    // Registered on first use: it reads from its cursor, so it catches up on every event stored before.
    const stories = watchCardStories(h.eventConsumers, h.d.db);
    await h.eventConsumers.idle();
    return c.json(stories.read(project, card) ?? buildStory(h.d.db, project, card, new Date(), 0));
  });

  // The event log (ADR 0072), paged by seq. A card's events outlive it, so the card itself is not looked up.
  const eventsOf = (c: Context, slug: string, card?: string) => {
    const query = EventsQuery.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "after is a seq (0 or more) and limit is 1 to 500" }, 400);
    if (!h.projects.list().some((p) => p.slug === slug)) return c.json({ error: `no project ${slug}` }, 404);
    const { after, limit } = query.data;
    return c.json(
      card === undefined ? h.events.ofProject(slug, after, limit) : h.events.ofCard(slug, card, after, limit),
    );
  };
  app.get("/api/projects/:slug/events", (c) => eventsOf(c, c.req.param("slug")));
  app.get("/api/cards/:project/:id/events", (c) => {
    const { project, id } = c.req.param();
    if (!EventSubject.shape.card.safeParse(id).success) return c.json({ error: "invalid card id" }, 400);
    return eventsOf(c, project, id);
  });

  // Approvals: always biometric (decision 37).
  app.post("/api/cards/:project/:id/approve", async (c) => {
    const denied = requireElevation(c);
    if (denied) return denied;
    const { project, id } = c.req.param();
    if (h.runner.approve(project, id)) {
      tapped(project, id, "approval");
      return c.json({ ok: true });
    }
    // An approve that arrives late (a double tap, another device, a retry) finds the card merging or merged
    // already: nothing to do, and nothing wrong.
    let status: string | undefined;
    try {
      status = (await h.cardDetails(project, id))?.card.status;
    } catch (e) {
      console.error(`approve ${project}/${id}: reading the card failed`, e);
    }
    return c.json({ ok: status === "merging" || status === "done" });
  });
  // The Approvals page (FIX-57): cards waiting for the user's approval and the merge queue, per project or for all.
  app.get("/api/projects/:slug/train", (c) => c.json(h.queue.view(c.req.param("slug"))));
  app.get("/api/train", (c) => c.json(h.queue.view()));
  // An approval batch: every kept card approved, every dropped card back to Ready or Cancelled, one Face ID.
  app.post("/api/train/approve", async (c) => {
    const denied = requireElevation(c);
    if (denied) return denied;
    const raw = await c.req.text();
    let body: ApproveBatchRequest;
    try {
      body = ApproveBatchRequest.parse(raw ? JSON.parse(raw) : {});
    } catch (e) {
      return c.json({ error: `invalid approval batch: ${e instanceof Error ? e.message : String(e)}` }, 400);
    }
    const result = h.approveBatch(body);
    for (const key of result.approved) {
      const slash = key.indexOf("/");
      tapped(key.slice(0, slash), key.slice(slash + 1), "approval");
    }
    return c.json(result);
  });
  // Retrying a blocked card is a card action: the passkey session's tap is enough, as in the chat.
  app.post("/api/cards/:project/:id/retry", async (c) => {
    try {
      const raw = await c.req.text();
      const body = z.object({ reason: RetryReason.optional() }).parse(raw ? JSON.parse(raw) : {});
      await h.retryCard(c.req.param("project"), c.req.param("id"), body.reason ?? "Retried by the user.");
      tapped(c.req.param("project"), c.req.param("id"), "retry");
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
    return c.json({ ok: true });
  });
  // Model catalogue and a card's model override (UI-51).
  app.get("/api/models", (c) => c.json(h.modelCatalogue()));
  app.get("/api/cards/:project/:id/model", async (c) => {
    const { project, id } = c.req.param();
    try {
      return c.json(await h.cardModel(project, await h.cardRefId(project, id)));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
  });
  // Each model's relative quota cost for the Bite dropdown (UI-45): measured or estimated cost per 1k tokens, and the
  // model the card runs on without an override (the matrix's configured fang pick for its risk) to compare with.
  app.get("/api/cards/:project/:id/model/costs", async (c) => {
    const { project, id } = c.req.param();
    let details: Awaited<ReturnType<typeof h.cardDetails>>;
    try {
      details = await h.cardDetails(project, id);
    } catch (e) {
      return c.json(
        { error: `cannot read ${project}/${id}: ${e instanceof Error ? e.message : String(e)}` },
        500,
      );
    }
    if (!details) return c.json({ error: `${project} has no card ${id}` }, 404);
    const settings = d.settings.get();
    const ais = h.modelCatalogue().ais;
    const ledger = h.sessions.ledger;
    const pick = settings.ais.find((e) => e.id === resolveCell(settings, "fang", details.card.risk).pick);
    const model = pick
      ? catalogueModelFor(
          ais.find((a) => a.runtime === pick.runtime),
          pick.model,
          (requested) => ledger.answeredAs(pick.runtime, requested, QUOTA_RATE_DAYS),
        )
      : null;
    const reference = pick && model ? { runtime: pick.runtime, model } : null;
    return c.json(modelQuotaCosts(ais, ledger.modelRates(QUOTA_RATE_DAYS), reference));
  });
  app.put("/api/cards/:project/:id/model", async (c) => {
    const { project, id } = c.req.param();
    const body = SetModelOverrideRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "give runtime, model and optionally effort" }, 400);
    try {
      return c.json(await h.setModelOverride(project, await h.cardRefId(project, id), body.data));
    } catch (e) {
      return c.json(
        { error: `cannot set the model of ${project}/${id}: ${e instanceof Error ? e.message : String(e)}` },
        400,
      );
    }
  });
  app.delete("/api/cards/:project/:id/model", async (c) => {
    const { project, id } = c.req.param();
    try {
      return c.json(await h.setModelOverride(project, await h.cardRefId(project, id), null));
    } catch (e) {
      return c.json(
        {
          error: `cannot remove the model of ${project}/${id}: ${e instanceof Error ? e.message : String(e)}`,
        },
        400,
      );
    }
  });
  // Editing a card that is not running is a card action too: a tap is enough.
  app.post("/api/cards/:project/:id/edit", async (c) => {
    const { project, id } = c.req.param();
    try {
      const body = EditCardRequest.safeParse(await c.req.json());
      if (!body.success) {
        const why = body.error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": "));
        throw new Error(why.join("; "));
      }
      await h.editCard(project, id, body.data);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return c.json({ error: `cannot edit ${project}/${id}: ${why}` }, 400);
    }
    return c.json({ ok: true });
  });
  /** The card whose write request or scope widening `id` is, read before the answer removes it. */
  const askedByCard = (id: string) =>
    [...h.runner.pendingWrites(), ...h.runner.pendingScopes()].find((p) => p.id === id);
  app.post("/api/actions/:id/approve", async (c) => {
    const id = c.req.param("id");
    // An adoption and a scope widening need only the tap of a passkey session (other card actions do not wait,
    // ADR 0026); everything else, and any unknown id, needs Face ID / Touch ID.
    if (h.confirmation(id) !== "tap") {
      const denied = requireElevation(c);
      if (denied) return denied;
    }
    try {
      const asked = askedByCard(id);
      await h.approveAction(id);
      if (asked) tapped(asked.project, asked.card, "answer");
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
    return c.json({ ok: true });
  });
  // Refusing changes nothing, so a passkey session is enough.
  app.post("/api/actions/:id/reject", (c) => {
    try {
      const asked = askedByCard(c.req.param("id"));
      h.rejectAction(c.req.param("id"));
      if (asked) tapped(asked.project, asked.card, "answer");
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
    return c.json({ ok: true });
  });

  // Rescue (ADR 0014): starting and shipping are biometric; closing without shipping changes nothing.
  const failed = (c: Context, e: unknown) =>
    c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  app.get("/api/projects/:slug/rescue", (c) => {
    const r = h.rescue.get(c.req.param("slug"));
    return c.json(r ? { card: r.card.id, sessionId: r.sessionId, pr: r.pr, shipping: r.shipping } : null);
  });
  app.post("/api/projects/:slug/rescue", async (c) => {
    const denied = requireElevation(c);
    if (denied) return denied;
    const body = z.object({ goal: z.string().min(1).max(4_000) }).parse(await c.req.json());
    try {
      const r = await h.startRescue(c.req.param("slug"), body.goal);
      return c.json({ card: r.card.id, sessionId: r.sessionId });
    } catch (e) {
      return failed(c, e);
    }
  });
  app.post("/api/projects/:slug/rescue/ship", async (c) => {
    const denied = requireElevation(c);
    if (denied) return denied;
    try {
      return c.json({ outcome: await h.shipRescue(c.req.param("slug")) });
    } catch (e) {
      return failed(c, e);
    }
  });
  app.post("/api/projects/:slug/rescue/abort", async (c) => {
    try {
      await h.abortRescue(c.req.param("slug"));
      return c.json({ ok: true });
    } catch (e) {
      return failed(c, e);
    }
  });

  // Feast.
  // A snapshot: after a restart the app must not wait for the first tick to drop the update line (FIX-116).
  app.get("/api/feast", (c) => c.json(h.feastSnapshot()));
  app.post("/api/feast/shares", async (c) => {
    const shares = z.record(z.string(), z.number().min(0).max(100)).parse(await c.req.json());
    d.settings.update({ feast: { shares } });
    return c.json(await h.tick());
  });
  app.post("/api/feast/resume", async (c) => {
    const body = z.object({ project: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "resume needs a project" }, 400);
    try {
      const reply = await h.resumeQuota(body.data.project);
      return c.json({ reply, feast: await h.tick() });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  releaseRoutes(app, { heart: h, elevated });
  // Update now (boros#1390): the batched patch release goes out early, from the button next to the "update batched"
  // line or `boros release now`. It goes through main's CI, the release pull request's CI and the safe drain like any
  // release, so it needs no Face ID; asking again starts nothing more. The button names the batch it was shown
  // (`batch`), so a late tap never closes the window of a batch that replaced it; the CLI names none.
  const releaseNow = async (c: Context) => {
    const text = await c.req.text().catch(() => "");
    let raw: unknown = {};
    try {
      raw = text.trim() ? JSON.parse(text) : {};
    } catch {
      return c.json({ error: "release now takes a JSON body: { batch?: string }" }, 400);
    }
    const body = z.object({ batch: z.string().min(1).max(100).optional() }).safeParse(raw);
    if (!body.success) return c.json({ error: "release now takes { batch?: string }: the batch shown" }, 400);
    try {
      return c.json({ reply: h.releaseNow(body.data.batch) });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
    }
  };
  app.post("/api/cli/release/now", releaseNow);
  app.post("/api/release/now", releaseNow);
  // GET /api/projects/:slug/watches (boros#797): what a chat pins, asked when it opens and after a reconnect.
  watchesRoutes(app, {
    hasProject: (slug) => h.projects.list().some((p) => p.slug === slug),
    list: (slug) => h.watches.list(slug),
  });
  activityRoutes(app, {
    db: () => h.d.db,
    hasProject: (slug) => h.projects.list().some((p) => p.slug === slug),
    incidents: () => h.incidents,
    operatorModes: () => operatorShadowOf(h)?.modes() ?? [],
  });
  // GET /api/operator (boros#1454). A partial fake heart has no operator shadow: the route answers an empty record.
  operatorRoutes(app, {
    view: () => operatorShadowOf(h)?.view() ?? { promoteAfter: OPERATOR_PROMOTE_AFTER, types: [] },
  });
  safetyRoutes(app, {
    safety: () => h.safety,
    hasProject: (slug) => h.projects.list().some((p) => p.slug === slug),
  });
  routingRoutes(app, {
    heart: {
      get sessions() {
        return h.sessions;
      },
      get usage() {
        return h.usage;
      },
      cardDetails: (project, card) => h.cardDetails(project, card),
    },
    settings: d.settings,
    runtimeStatus: d.runtimeStatus,
    isolated: d.isolated,
  });

  // Settings: every tunable value, with defaults, overrides and a change log (decision 43).
  app.get("/api/settings", (c) =>
    c.json({ values: d.settings.get(), defaults: d.settings.defaults(), overrides: d.settings.overrides() }),
  );
  app.put("/api/settings", async (c) => {
    const patch = await c.req.json();
    const touchesSecurity = JSON.stringify(patch).match(
      /"(sandbox|roles|ais|routing|runtimes|quality|scope)"/,
    );
    if (touchesSecurity && !elevated(c)) return deny(c);
    if (patch && typeof patch === "object" && "routingRevision" in patch) {
      if (patch.routingRevision !== routingRevision(d.settings.get()))
        return c.json(
          { error: "AI settings changed in another tab. Review your draft and save again." },
          409,
        );
      delete patch.routingRevision;
    }
    try {
      return c.json({ values: d.settings.update(patch), overrides: d.settings.overrides() });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });
  app.post("/api/settings/reset", async (c) => {
    const { path } = z.object({ path: z.string() }).parse(await c.req.json());
    return c.json({ values: d.settings.reset(path), overrides: d.settings.overrides() });
  });
  app.get("/api/settings/changelog", (c) => {
    const file = join(d.settingsRepo, "changelog.jsonl");
    const lines = existsSync(file)
      ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).slice(-200)
      : [];
    return c.json(lines.map((l) => JSON.parse(l)).reverse());
  });

  // Notifications.
  app.get("/api/notifications", (c) => c.json(h.notifier.list()));
  app.post("/api/notifications/read", (c) => {
    h.notifier.markRead();
    return c.json({ ok: true });
  });
  app.get("/api/inbox", (c) => {
    const query = InboxQuery.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "unknown inbox filter or page" }, 400);
    return c.json(h.notifier.inbox(query.data));
  });
  app.get("/api/notifications/:id", (c) => {
    const found = h.notifier.get(c.req.param("id"));
    return found ? c.json(found) : c.json({ error: "no such notification" }, 404);
  });
  app.post("/api/notifications/:id/read", (c) =>
    h.notifier.markOneRead(c.req.param("id"))
      ? c.json({ ok: true })
      : c.json({ error: "no such notification" }, 404),
  );
  app.get("/api/push/key", (c) => c.json({ key: h.notifier.publicKey() }));
  app.post("/api/push/subscribe", async (c) => {
    h.notifier.subscribe(await c.req.json());
    return c.json({ ok: true });
  });

  // Live updates.
  app.get(
    "/ws",
    upgradeWebSocket((c) => {
      if (!authed(c)) return { onOpen: (_e, ws) => ws.close(4401, "unauthenticated") };
      return liveSocket(h);
    }),
  );

  // The PWA.
  if (existsSync(d.uiDist)) {
    // The build's assets are named by their content, so a reload takes them from the browser (FIX-59). Never the
    // page answered for a missing one.
    app.use("/assets/*", async (c, next) => {
      await next();
      if (c.res.status === 200 && !c.res.headers.get("content-type")?.startsWith("text/html"))
        c.res.headers.set("cache-control", "public, max-age=31536000, immutable");
    });
    app.use("/*", serveStatic({ root: d.uiDist }));
    app.get("*", (c) => c.html(readFileSync(join(d.uiDist, "index.html"), "utf8")));
  } else {
    app.get("/", (c) => c.text("boros heart is running. Build the UI with `pnpm build`."));
  }

  app.onError((err, c) => c.json({ error: err.message }, 500));
  return { app, injectWebSocket };
}
