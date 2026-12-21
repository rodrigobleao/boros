import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  type Card,
  type ChatMode,
  DEFAULT_CHAT_TITLE,
  isSingleRepo,
  type RuntimeId,
  type SessionInfo,
  type SessionKind,
  type Tier,
} from "@boros/shared";
import { analysisInstructions } from "../analysis/analysis";
import { applyFindings, skipFindings, startAnalysis } from "../analysis/session";
import { Git, hasOrigin } from "../git";
import type { Heart } from "../heart";
import { acts, inspectorTools } from "../inspector/registry";
import type { InspectorContext, InspectorTool } from "../inspector/types";
import type { GroomingStart } from "../loops/grooming";
import { groomingProject, markGroomingSession } from "../loops/grooming-guard";
import { memoryFor } from "../memory/inject";
import type { OperatorStart } from "../operator";
import { projectContext } from "../project/context";
import { budgetGated } from "../scheduler/budget-policy";
import { unproducedContracts } from "../scheduler/preflight";
import { type QueuePicture, queuePicture, queuePictureLines } from "../scheduler/queue-holders";
import { planBatch } from "../scheduler/select";
import { cardChatTitle, titleFromMessage } from "../sessions/chats";
import { SEED_MESSAGES, withConversation } from "../sessions/manager";
import type { HeadAction } from "../sessions/protocol";
import { typedCommand } from "../sessions/protocol";
import { transcriptFile } from "../status/board";
import { maskSecrets } from "../transcripts/mask";
import { watchTools } from "../watches/tools";
import { WATCHES_CONSUMER, type WatchDeps } from "../watches/watches";
import { actionTools } from "./action-tools";
import { headCheckouts } from "./head-checkout";
import { BOROS_HEAD_TITLE, HEART_CARD } from "./support";

/** Head chats: Boros Heads, card chats, their facts and the messages boros adds to them. */
export class HeartHeads {
  /**
   * The read-only inspector tools a session of this project gets (ADR 0049): a project's session reads its own
   * project, a global one (null) every project. Every read goes through the database's reads or a service's.
   */
  inspectorTools(this: Heart, project: string | null): InspectorTool[] {
    return inspectorTools(this.inspectorContext(project));
  }

  /** Every tool a session gets: the inspector's reads and, for a head, the actions it may run (HEART-133). */
  sessionTools(
    this: Heart,
    project: string | null,
    session: { id: string; kind: SessionKind },
  ): InspectorTool[] {
    const reads = this.inspectorTools(project);
    // An analysis chat only reads (HEART-83): its proposals are applied by the user, never by the session.
    if (this.analyses.chat(session.id)) return reads;
    const run = (action: HeadAction) =>
      onceInTurn(this, session.id, action, action.action, () => this.toolAction(project, session.id, action));
    // An operator's run (HEART-130) gets only its own tool set, each with its incident as reason. It is stored as
    // a rescue session, which acts() does not cover.
    const operator = this.operator.toolsFor(session.id, run);
    if (operator) return [...reads, ...operator];
    // A nightly grooming run (HEART-33) acts through the head's card tools; its guard refuses all but its three.
    if (this.grooming.isRun(session.id) && groomingProject(this.d.db, session.id) !== null)
      return [...reads, ...actionTools(run)];
    if (!acts(session.kind)) return reads;
    // Like an action, a watch call the turn already made is not made again by the AI that carries the turn on.
    const watches = watchTools(this.watches, project, session.id).map((tool) => ({
      ...tool,
      handler: (input: unknown) =>
        onceInTurn(this, session.id, { tool: tool.name, input }, "call", () => tool.handler(input)),
    }));
    return [...reads, ...actionTools(run), ...watches];
  }

  /**
   * Start the operator's session for an incident (HEART-130): a head-like session in the project's main repository
   * (read-only), routed by the `operator` row of the matrix, with no chat of its own: its report goes to the Boros Head
   * chat.
   */
  startOperator(this: Heart, spec: OperatorStart): void {
    const project = this.projects.get(spec.project);
    const [main, ...others] = project.repos;
    if (!main) throw new Error(`project ${spec.project} has no repository`);
    this.sessions.start({
      id: spec.id,
      project: spec.project,
      // Not "head": it has no chat, so after a restart carryOn must finish its turn and end it, and the chats
      // listing must never show it.
      kind: "rescue",
      role: "operator",
      risk: null,
      title: spec.title,
      cardId: null,
      cwd: main.path,
      level: "planner",
      instructions: spec.instructions,
      readDirs: [...others.map((r) => r.path), this.status.dir(spec.project)],
      skillDirs: [],
      allowWebSearch: false,
    });
  }

  /**
   * Start a project's nightly grooming session (HEART-33, ADR 0104), as an operator runbook: marked as grooming first,
   * so every action it sends passes the grooming guard, then a session like the operator's (no chat of its own, in the
   * project's main repository, read-only) routed by the `planning` row of the matrix (ADR 0087).
   */
  startGrooming(this: Heart, spec: GroomingStart): void {
    const project = this.projects.get(spec.project);
    const [main, ...others] = project.repos;
    if (!main) throw new Error(`project ${spec.project} has no repository`);
    markGroomingSession(this.d.db, spec.id, spec.project);
    this.sessions.start({
      id: spec.id,
      project: spec.project,
      // As the operator's: no chat, so after a restart carryOn finishes its turn and ends it.
      kind: "rescue",
      role: "planning",
      risk: null,
      title: spec.title,
      cardId: null,
      cwd: main.path,
      level: "planner",
      instructions: spec.instructions,
      readDirs: [...others.map((r) => r.path), this.status.dir(spec.project)],
      skillDirs: [],
      allowWebSearch: false,
    });
  }

  /** What the inspector tools of a session of this project read: the heart's own reads and services. */
  inspectorContext(this: Heart, project: string | null): InspectorContext {
    const db = this.d.db;
    return {
      project,
      db: {
        get: (sql, ...params) => db.get(sql, ...params),
        all: (sql, ...params) => db.all(sql, ...params),
        kvGet: (key) => db.kvGet(key),
      },
      cards: {
        list: (slug) =>
          db
            .all<{ json: string; updated_at: string }>(
              slug === null
                ? "SELECT json, updated_at FROM cards ORDER BY project, rowid"
                : "SELECT json, updated_at FROM cards WHERE project = ? ORDER BY rowid",
              ...(slug === null ? [] : [slug]),
            )
            .map((r) => ({ card: JSON.parse(r.json) as Card, updatedAt: r.updated_at })),
      },
      sessions: this.sessions,
      notifier: this.notifier,
      digest: this.digest,
      interviews: this.interviews,
      usage: this.usage,
      updater: this.updater,
      settings: () => this.d.settings.get(),
      scheduling: {
        input: (cards) => this.schedulingInput(cards),
        load: () => ({
          active: this.activeCount(),
          resuming: this.resumeList().length,
          signals: this.signals(),
        }),
        allows: (slug, card) => this.economy.hungry(slug) && this.dispatchable(slug)(card),
        hold: (slug, card) => this.cardHold(slug, card),
        queue: (slug, cards) => this.queuePicture(slug, cards),
      },
      // The inner backend, not the cached one: a finished state read there wakes the heart, and an inspector only reads.
      checks: async (slug, card, branch) => {
        const found = this.projects.list().find((p) => p.slug === slug);
        if (!found) throw new Error(`project ${slug} is not registered`);
        return this.d.backend.checks(found, card, branch);
      },
      ciJobs: async (slug, target) => {
        const found = this.projects.list().find((p) => p.slug === slug);
        if (!found) throw new Error(`project ${slug} is not registered`);
        if (target.kind === "branch") {
          const read = this.d.backend.failedJobs?.bind(this.d.backend);
          if (!read) throw new Error("this backend cannot read CI logs");
          return read(found, target.card, target.branch);
        }
        const repo = found.repos.find((r) => r.name === (target.repo ?? found.repos[0]?.name));
        if (!repo) throw new Error(`project ${slug} has no repository ${target.repo ?? ""}`);
        const read = this.d.backend.refFailedJobs?.bind(this.d.backend);
        if (!read) throw new Error("this backend cannot read CI logs");
        return read(found, repo.name, await new Git(repo.path).defaultBranch());
      },
      paths: this.d.paths,
      now: this.now,
      build: () => this.build,
      footprint: () => this.janitor.footprint(),
    };
  }

  /**
   * Why a Ready card may not start for a reason outside the scheduler's own functions: the same checks the tick makes
   * (HeartScheduling.startable and tick), told in words. Null when none holds it.
   */
  cardHold(this: Heart, project: string, card: Card): string | null {
    const key = `${project}/${card.id}`;
    if (this.running.has(key)) return "it is starting now";
    if (this.editing.has(key)) return "it is being edited";
    if (this.scopePending(project, card.id)) return "the judge is deciding its refreshed write scope";
    const spec = this.specHold(card);
    if (spec) return spec;
    if (this.splitHeld(project, card))
      return "its write scope is above scheduler.scopeCap and its split failed: split it with update_card";
    const safety = this.safetyHoldCard(card, this.resumeList().includes(key), this.readyCached(project));
    if (safety) return safety;
    const wake = this.wakeups.holding(project, card.id, this.now());
    if (wake) return `quota: paused for the ${wake.window} window until ${wake.wakeAt}`;
    const runtime = this.runtimeQuotaHold(project, card);
    if (runtime) return runtime;
    const main = this.mainHold(project, card);
    if (main) return main;
    // A card holding a budget pass (bitten, on its automatic retry) is not held by the error budget (boros#1351).
    if (
      !this.resumeList().includes(key) &&
      !this.biteQueue.list(project).some((e) => e.source === "bite" && e.card === card.id)
    ) {
      const budget = this.budgetHoldOf(project, card);
      if (budget) return budget;
    }
    const github = this.d.settings.get().github;
    if (this.connectivity.isOffline() && !this.connectivity.startsAllowed(github.offlineStartHours))
      return "offline: nothing new starts until the connection is back";
    const reserve = this.connectivity.readReserve(github.readReserve);
    if (reserve) return `GitHub's read budget is low: nothing new starts until ${reserve.toISOString()}`;
    if (this.updater.holding()) return "a self-update is due: new cards wait for the restart";
    const battery = this.batteryHold();
    if (battery) return battery;
    return null;
  }

  /**
   * Why the error budget holds a Ready feature now, or null (boros#1399): the plan the tick makes over the project's
   * cards, in the slots free now (at least one), says whether a startable non-feature card takes the slot or
   * slo.burnFeatureSlots features already run.
   */
  budgetHoldOf(this: Heart, project: string, card: Card): string | null {
    const budget = this.budgetFor(project);
    if (!budget || !budgetGated(card, budget)) return null;
    const known = this.cachedCards(project).filter((c) => c.id !== card.id);
    const cards = this.asPlanned(project, [...known, card]);
    const slots = Math.max(1, this.d.settings.get().scheduler.maxAgents - this.activeCount());
    const plan = planBatch(
      this.schedulingInput(cards),
      slots,
      this.startable(cards, this.dispatchable(project)),
      (c) => !this.running.has(`${c.project}/${c.id}`),
    );
    return plan.budgetHeld.get(card.id)?.why ?? null;
  }

  /**
   * A project's queue now (HEART-161): the agent slots it uses against scheduler.maxAgents, and the files its Ready
   * cards wait on with their holders, read from planBatch's decision over the input the tick plans from. Every Ready
   * card the scheduler could pick competes, eating or not, so the picture is there before an eat.
   */
  queuePicture(this: Heart, slug: string, cards: Card[]): QueuePicture {
    const planned = this.asPlanned(slug, cards);
    const input = this.schedulingInput(planned);
    const unproduced = unproducedContracts(planned);
    const maxAgents = this.d.settings.get().scheduler.maxAgents;
    const plan = planBatch(
      input,
      maxAgents,
      (c) =>
        !HEART_CARD.test(c.id) &&
        !unproduced.has(c.id) &&
        this.specHold(c) === null &&
        !this.scopePending(slug, c.id) &&
        !this.splitHeld(slug, c),
    );
    // While the error budget burns, how many features yielded to fixes and ran under the limit (boros#1399): shown
    // once a feature did either, so a burn that held nothing yet names no error budget.
    const yields = this.budgetOf(slug) ? this.budgetYield(slug) : null;
    return queuePicture(plan, input, {
      used: this.runningIn(slug).length,
      active: this.activeCount(),
      maxAgents,
      ...(yields
        ? {
            budget: {
              yielded: yields.yielded.length,
              ran: yields.ran.length,
              limit: this.d.settings.get().slo.burnFeatureSlots,
              since: yields.since,
            },
          }
        : {}),
    });
  }

  /** The queue picture as the status file and rattle show it. */
  queueStatusLines(this: Heart, slug: string, cards: Card[] = this.cachedCards(slug)): string[] {
    return queuePictureLines(this.queuePicture(slug, cards));
  }

  // ---------- heads ----------

  /**
   * The current Boros Head of a project, or the global head when project is null. Created on first use. Project-wide
   * events go to it (ADR 0027).
   */
  head(
    this: Heart,
    projectSlug: string | null,
    override?: { runtime: RuntimeId; tier: Tier },
    seed?: string,
  ): SessionInfo {
    const key = projectSlug ?? "";
    const existing = this.heads.get(key);
    if (existing && !override) {
      const info = this.sessions.get(existing);
      if (info && info.state !== "ended") return info;
    }
    if (projectSlug !== null) {
      const current = this.sessions.chats.currentBoros(projectSlug);
      if (current) return this.reviveChat(current.sessionId, override, seed);
      const id = randomUUID();
      this.sessions.chats.register(id, projectSlug, "boros", null);
      const info = this.spawnProjectHead(projectSlug, { id, title: BOROS_HEAD_TITLE, override });
      this.heads.set(key, info.id);
      return info;
    }
    // After a restart the interview continues where it stopped: seed the new head with the previous one.
    if (!seed && !existing) seed = this.previousGlobalConversation();
    const instructions = this.instructions.global(this.projects.list(), memoryFor(this, null));
    // The conversation a new global session inherits is not in its own messages: a fail-over keeps it (boros#1285).
    const seeded = withConversation(instructions, seed);
    const info = this.sessions.start({
      project: null,
      kind: "global",
      role: "head",
      risk: null,
      title: BOROS_HEAD_TITLE,
      cardId: null,
      cwd: this.d.paths.settingsRepo,
      level: "planner",
      instructions: seeded,
      baseInstructions: seeded,
      readDirs: [
        ...this.projects.list().flatMap((p) => p.repos.map((r) => r.path)),
        this.d.paths.prey,
        this.d.paths.references,
        this.d.paths.status,
      ],
      skillDirs: [join(this.d.paths.brain, "skills")],
      allowWebSearch: true,
      override,
    });
    if (existing && override) this.sessions.end(existing);
    this.heads.set(key, info.id);
    return this.sessions.get(info.id) ?? info;
  }

  /** Start a project's head session: the chat's agent, in the project's main repository (read-only). */
  spawnProjectHead(
    this: Heart,
    projectSlug: string,
    opts: { id: string; title: string; seed?: string; override?: { runtime: RuntimeId; tier: Tier } },
  ): SessionInfo {
    const project = this.projects.get(projectSlug);
    const [main, ...others] = project.repos;
    if (!main) throw new Error(`project ${projectSlug} has no repository`);
    // An analysis chat keeps its type's sources whenever it is revived, so follow-up questions go on with them.
    const analysis = this.analyses.chat(opts.id);
    const instructions = analysis
      ? analysisInstructions(this.d.paths.brain, project, analysis.type)
      : this.instructions.head(
          project,
          this.d.settings.get(),
          `${projectContext(project, this.prey, this.d.paths.references)}\n\n${this.statusFacts(projectSlug)}`,
          memoryFor(this, projectSlug),
        );
    const info = this.sessions.start({
      id: opts.id,
      project: projectSlug,
      kind: "head",
      role: analysis ? "planning" : "head",
      risk: null,
      title: opts.title,
      cardId: null,
      // The head runs in the project's main repository (read-only), so the runtime loads its own rules.
      cwd: main.path,
      level: analysis ? "investigator" : "planner",
      instructions: withConversation(instructions, opts.seed),
      // A head moved to another AI after a quota refusal is seeded again from the chat (boros#1285).
      baseInstructions: instructions,
      readDirs: [
        ...others.map((r) => r.path),
        this.d.paths.prey,
        this.d.paths.references,
        this.status.dir(projectSlug),
      ],
      skillDirs: [join(this.d.paths.brain, "skills")],
      allowWebSearch: true,
      override: opts.override,
    });
    this.status.schedule(project);
    return this.sessions.get(info.id) ?? info;
  }

  /** Start an analysis session (HEART-83) in its own chat; see analysis/session.ts. */
  startAnalysis(this: Heart, projectSlug: string, type: string, mode?: ChatMode): SessionInfo {
    return startAnalysis(this, projectSlug, type, { mode });
  }

  /** Apply the proposals of findings of an analysis chat's report, each as an audited command. */
  applyFindings(this: Heart, sessionId: string, findings: number[], asked = true) {
    return applyFindings(this, sessionId, findings, asked);
  }

  /** Mark findings of an analysis chat's report as not wanted. */
  skipFindings(this: Heart, sessionId: string, findings: number[]) {
    return skipFindings(this, sessionId, findings);
  }

  /** The report an analysis chat holds, with what was applied or skipped; null for any other chat. */
  reviewOf(this: Heart, sessionId: string) {
    return this.analyses.review(sessionId);
  }

  /** What the last analysis of a type in a project measurably cost; null when none ran. */
  lastAnalysis(this: Heart, projectSlug: string, type: string) {
    return this.analyses.last(projectSlug, type);
  }

  /**
   * Run an open chat's head again, reseeded from the chat's own messages: after a restart, or with another model.
   * The chat keeps its id, history and mode.
   */
  reviveChat(
    this: Heart,
    sessionId: string,
    override?: { runtime: RuntimeId; tier: Tier },
    seed?: string,
  ): SessionInfo {
    const info = this.sessions.get(sessionId);
    const chat = this.sessions.chats.get(sessionId);
    if (!info || !chat) throw new Error("unknown chat");
    if (info.chat?.archivedAt) throw new Error("this chat is archived; it is in History");
    if (this.sessions.isLive(sessionId) && !override) return info;
    const history = seed ?? this.conversationOf(sessionId);
    if (this.sessions.isLive(sessionId)) this.sessions.end(sessionId);
    const started = this.spawnProjectHead(chat.project, {
      id: sessionId,
      title: info.title,
      seed: history,
      override,
    });
    if (chat.info.kind === "boros") this.heads.set(chat.project, sessionId);
    return started;
  }

  /** A chat's own last messages, to seed its head. */
  conversationOf(this: Heart, sessionId: string): string | undefined {
    const text = this.sessions
      .messages(sessionId)
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-SEED_MESSAGES)
      .map((m) => `${m.role}: ${m.text}`)
      .join("\n");
    return text || undefined;
  }

  /** The global head's previous conversation (project heads are revived from their own chat). */
  previousGlobalConversation(this: Heart): string | undefined {
    const last = this.d.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE kind = ? AND project IS NULL ORDER BY started_at DESC LIMIT 1",
      "global",
    );
    return last ? this.conversationOf(last.id) : undefined;
  }

  /** A fresh Boros Head: the old one moves to History and project-wide events go to the new one. */
  newBorosHead(this: Heart, projectSlug: string): SessionInfo {
    this.projects.get(projectSlug);
    const current = this.sessions.chats.currentBoros(projectSlug);
    if (current) this.archiveChat(current.sessionId);
    this.heads.delete(projectSlug);
    return this.head(projectSlug);
  }

  /** A free chat ("+"): titled from its first message unless the user names it. */
  createChat(this: Heart, projectSlug: string, title?: string): SessionInfo {
    this.projects.get(projectSlug);
    const id = randomUUID();
    this.sessions.chats.register(id, projectSlug, "free", null);
    if (title) this.sessions.chats.setTitleSource(id, "user");
    return this.spawnProjectHead(projectSlug, { id, title: title ?? DEFAULT_CHAT_TITLE });
  }

  /**
   * The chat about a card: the open one if there is one (no head starts), else a new one titled
   * "<ID> · <card title>", which opens with `message`.
   */
  async openCardChat(
    this: Heart,
    projectSlug: string,
    cardId: string,
    message?: string,
    mode?: ChatMode,
  ): Promise<{ session: SessionInfo; created: boolean }> {
    const project = this.projects.get(projectSlug);
    const open = this.sessions.chats.forCard(projectSlug, cardId);
    const opened = open && this.sessions.get(open.sessionId);
    if (opened) return { session: opened, created: false };
    const card = await this.findCard(project, cardId);
    // Two taps at once: the first to get here owns the chat.
    const again = this.sessions.chats.forCard(projectSlug, cardId);
    const raced = again && this.sessions.get(again.sessionId);
    if (raced) return { session: raced, created: false };
    const id = randomUUID();
    this.sessions.chats.register(id, projectSlug, "card", cardId);
    const spawned = this.spawnProjectHead(projectSlug, {
      id,
      title: cardChatTitle(card, isSingleRepo(project)),
    });
    // Set before the opening message, so the head's first questions already follow it.
    const session = mode ? this.sessions.setChatMode(id, mode) : spawned;
    if (message)
      void this.chat(id, message).catch((e) => this.problem(e, `the opening message of ${cardId}'s chat`));
    return { session, created: true };
  }

  /** The user renamed a chat: it is never renamed automatically again. */
  renameChat(this: Heart, sessionId: string, title: string): SessionInfo {
    const chat = this.sessions.chats.get(sessionId);
    if (!chat) throw new Error("only a project's chats can be renamed");
    this.sessions.chats.setTitleSource(sessionId, "user");
    const info = this.sessions.setTitle(sessionId, title);
    this.status.schedule(this.projects.get(chat.project));
    return info;
  }

  /** Take a chat out of the sidebar: it stays readable in History. */
  archiveChat(this: Heart, sessionId: string): SessionInfo | undefined {
    const chat = this.sessions.chats.get(sessionId);
    if (!chat) throw new Error("only a project's chats can be archived");
    this.sessions.chats.archive(sessionId);
    // A lick all interview the user drops (or whose card ended) frees its slot for the next card.
    this.interviews.chatArchived(sessionId);
    if (this.heads.get(chat.project) === sessionId) this.heads.delete(chat.project);
    this.sessions.close(sessionId);
    this.headNotes.delete(sessionId);
    const project = this.projects.list().find((p) => p.slug === chat.project);
    if (project) this.status.schedule(project);
    return this.sessions.refresh(sessionId);
  }

  /** A message from the user in any chat tab. */
  async chat(this: Heart, sessionId: string, text: string): Promise<void> {
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    await this.systemEvents.userMessage(this.hub, info, () => this.takeChat(sessionId, text));
  }

  async takeChat(this: Heart, sessionId: string, text: string): Promise<void> {
    this.d.db.kvSet("activity.last", this.now().toISOString());
    let info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    if (info.kind === "fang" || info.kind === "chew") {
      if (this.runner.deliverReply(sessionId, text)) {
        this.wake();
        return;
      }
      if (info.state === "ended") throw new Error("this chat has ended; it is in the Trail");
      // A reviewer's output is a verdict, never a head's request: it takes no messages.
      if (info.kind === "chew")
        throw new Error("The reviewer works on its own. Write to the card's fang or to the boros chat.");
      // Steering inside the card's scope; scope changes are redirected by the fang protocol itself.
      void this.sessions.send(sessionId, text);
      return;
    }
    if (info.kind === "head") {
      if (info.chat?.archivedAt) throw new Error("this chat is archived; it is in History");
      // After a restart the chat's head starts again from the chat's own messages.
      if (!this.sessions.isLive(sessionId)) info = this.reviveChat(sessionId);
    } else if (info.state === "ended") throw new Error("this chat has ended; it is in the Trail");
    // A bare command typed in a head's chat runs at once. shed, evolve and the skills stay on their buttons.
    const typed = typedCommand(text);
    if (typed && (info.kind === "head" || info.kind === "global")) {
      this.sessionMessage(info.project, sessionId, text, "user");
      let reply: string;
      try {
        reply = await this.command(info.project, typed.command, typed.arg);
      } catch (e) {
        reply = `${typed.command} failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      this.sessionMessage(info.project, sessionId, reply);
      return;
    }
    if (info.kind === "head" && info.chat?.kind === "free" && info.chat.titleSource === "default") {
      this.sessions.chats.setTitleSource(sessionId, "auto");
      info = this.sessions.setTitle(sessionId, titleFromMessage(text));
      if (info.project) this.status.schedule(this.projects.get(info.project));
    }
    if (info.kind === "head" && info.project) await this.refreshStatus(info.project);
    if (info.kind === "rescue") {
      // A conversation with the user; its output requests nothing from the heart.
      await this.sessions.send(sessionId, text);
      return;
    }
    await this.headTurn(info, text, "user");
  }

  /**
   * The chat a watch or goal speaks in (boros#797): its own while it is open, started again when a restart ended its
   * head; once that chat is archived or gone, the project's Boros Head, created when the project has none left, so
   * what a watch has to say always has somewhere to go.
   */
  watchChat(this: Heart, project: string, sessionId: string): SessionInfo {
    const own = this.sessions.get(sessionId);
    if (!own || own.chat?.archivedAt) return this.head(project);
    return own.kind === "head" && !this.sessions.isLive(own.id) ? this.reviveChat(own.id) : own;
  }

  /**
   * One turn for the chat a watch wakes: the only model call a watch ever causes. It is Heart.headTurn for a message
   * the heart must never lose: a turn the runtime refuses for quota joins what the chat already waits to send again
   * (headTurn keeps only the earlier message for a turn of the heart's), so the chat's own quota pause sends the
   * watch's fact, once, with the rest: `refused` is called before the pause takes it, and the answer is `waiting`
   * (`watchPaused` then tells how that ended). A chat whose pause is being sent again right now, or whose interview
   * waits for quota, is `busy` and takes it at a later try. Whether the chat recorded the message at all is the caller's to check (`watchSaid`): a session its runtime
   * refused to resume answers before recording anything.
   */
  async watchTurn(
    this: Heart,
    project: string,
    chatId: string,
    text: string,
    refused: () => void,
  ): Promise<"waiting" | "busy" | undefined> {
    const info = this.sessions.get(chatId);
    if (!info) throw new Error(`the chat ${chatId} of ${project} is gone`);
    // The chat is busy with its own quota pause: nothing is written, and the watch's timer tries again.
    if (this.unpausing.has(info.id)) return "busy";
    if (this.interviews.pausedByQuota().some((p) => p.sessionId === info.id)) return "busy";
    this.headTurns.set(info.id, (this.headTurns.get(info.id) ?? 0) + 1);
    const waiting = this.headPause(info.id) !== null;
    const refreshing = this.syncHeadCheckout(info);
    if (refreshing) await refreshing;
    const turn = await this.sessions.send(info.id, text, "heart", this.headFacts(info));
    if (turn.escalated) {
      this.interviewEscalated(info.project, info.id, turn.escalated.reason);
      return undefined;
    }
    if (turn.quota) {
      const refusal = { runtime: info.runtime, ...turn.quota };
      refused();
      if (this.pauseInterview(info.project, info.id, refusal, text)) return "waiting";
      // As a message of the user's would: it is added to what waits, never dropped for it.
      if (this.pauseHead(info, refusal, text, null, { from: "user", resuming: false })) return "waiting";
    }
    try {
      await this.handleHeadOutput(info.project, turn.text, info.id);
    } finally {
      // The runtime took this turn, so it has room again: what the chat waited to send goes now.
      if (waiting && !turn.isError) this.wakeHead(info.id);
    }
    return undefined;
  }

  /**
   * The text of a watch's message as a chat may hold it: as it is, and with its secrets masked. Both are looked for,
   * whatever `transcripts.maskSecrets` says today: the setting may have changed since the chat recorded it.
   */
  watchForms(this: Heart, text: string): [string, string] {
    return [text, maskSecrets(text)];
  }

  /** Whether the chat holds the heart's message `text`, recorded at `since` or later (a watch's turn, boros#797). */
  watchSaid(this: Heart, chatId: string, text: string, since: string): boolean {
    return (
      this.d.db.get<{ id: string }>(
        "SELECT id FROM messages WHERE session_id = ? AND role = 'system' AND text IN (?, ?) AND at >= ? LIMIT 1",
        chatId,
        ...this.watchForms(text),
        since,
      ) !== undefined
    );
  }

  /**
   * Where a watch's turn stands once the runtime refused it for quota and the chat kept it (boros#797). While the
   * chat's pause (or its interview's) still holds the text, it waits: the pause sends it again by itself, and drops
   * it at its next try when the chat was archived or is gone meanwhile. Once the pause no longer holds it, the chat
   * either sent it again and was answered (its history then holds the heart's message that repeats it) or dropped
   * it unsent.
   */
  watchPaused(this: Heart, chatId: string, text: string, since: string): "waiting" | "sent" | "lost" {
    const kept = [
      this.headPause(chatId)?.message,
      this.interviews.pausedByQuota().find((p) => p.sessionId === chatId)?.message,
    ];
    if (kept.some((message) => message?.includes(text))) return "waiting";
    const [plain, masked] = this.watchForms(text);
    const again = this.d.db.get<{ id: string }>(
      `SELECT id FROM messages
        WHERE session_id = ? AND role = 'system' AND at >= ? AND text NOT IN (?, ?)
          AND (instr(text, ?) > 0 OR instr(text, ?) > 0)
        LIMIT 1`,
      chatId,
      since,
      plain,
      masked,
      plain,
      masked,
    );
    return again ? "sent" : "lost";
  }

  /** What the heart's watches read and do (boros#797): the board from the cache, the chats, the event cursor. */
  watchDeps(this: Heart): WatchDeps {
    const lastSeq = (): number =>
      this.d.db.get<{ s: number }>("SELECT COALESCE(MAX(seq), 0) AS s FROM events")?.s ?? 0;
    return {
      db: this.d.db,
      now: this.now,
      // Never boardView: it reconciles with GitHub, and each listing is an event the goals refresh on.
      cards: (slug) => this.boardViewOf(this.projects.get(slug), this.cachedCards(slug)),
      // Each card's own hold (the board shows only the first queued card's), and the scheduler's own merge-queue set.
      scheduler: (slug, cards) => ({
        hold: (card) => this.readyHold(slug, cards, card.id),
        queued: this.schedulingInput(cards).queued ?? new Set<string>(),
      }),
      cached: (slug) => this.cachedCards(slug),
      resolve: (slug, ref) => {
        const cards = this.cachedCards(slug);
        const exact = cards.find((c) => c.id === ref);
        if (exact) return { ok: true, id: exact.id };
        const found = this.cardByRef(slug, cards, ref);
        return found.ok ? { ok: true, id: found.card.id } : { ok: false, error: found.reason };
      },
      canonical: (slug, id) => this.cardAliases.idOf(slug, id) ?? id,
      caughtUp: () => this.eventConsumers.cursor(WATCHES_CONSUMER) >= lastSeq(),
      names: (slug, id) =>
        this.d.db
          .all<{ alias: string }>("SELECT alias FROM card_aliases WHERE project = ? AND id = ?", slug, id)
          .map((r) => r.alias),
      wake: (project, chat, text, refused) => this.watchTurn(project, chat, text, refused),
      said: (chat, text, since) => this.watchSaid(chat, text, since),
      paused: (chat, text, since) => this.watchPaused(chat, text, since),
      // Set by start(): a heart that was never started has no sessions to wait for.
      ready: () => this.recovering ?? Promise.resolve(),
      chat: (project, session) => this.watchChat(project, session).id,
      say: (project, chat, text) => {
        const message = this.storeMessage(chat, text);
        return () => this.hub.publish({ type: "chat.message", message }, project);
      },
      publish: (project, watches) => this.hub.publish({ type: "watches.updated", project, watches }, project),
      warn: (m) => this.d.log?.warn(m),
    };
  }

  /** Who answers a project head's questions: the user (manual) or the judge (autonomous). */
  setChatMode(this: Heart, sessionId: string, mode: ChatMode): SessionInfo {
    const info = this.sessions.setChatMode(sessionId, mode);
    this.sessionMessage(
      info.project,
      sessionId,
      mode === "autonomous"
        ? "Autonomous mode: the judge answers this chat's next questions for you and records each answer as a provisional decision."
        : "Manual mode: this chat's next questions wait for your answers.",
    );
    return info;
  }

  /** The board from GitHub and the status files from it, so a head never reads cards that changed or vanished. */
  async refreshStatus(this: Heart, projectSlug: string): Promise<void> {
    const project = this.projects.list().find((p) => p.slug === projectSlug);
    if (!project) return;
    await this.cards(project).catch((e) => this.problem(e, "card list"));
    await this.status.write(project).catch((e) => this.problem(e, "status files"));
  }

  /** Where a project's status files are, for the head's instructions. */
  statusFacts(this: Heart, projectSlug: string): string {
    const dir = this.status.dir(projectSlug);
    return `Card status (ADR 0012), refreshed by the heart on every card or session event and masked: ${join(dir, "cards.md")} (every unfinished card: status, question, last error, tokens, changed files, report); ${join(dir, transcriptFile("<CARD>"))} (last entries of each active card, the file cards.md names: the card's id with "-" for "#"); ${join(dir, "chats.md")} (the project's open chats and the card or subject each is shaping: another chat may be working on the same card).`;
  }

  /**
   * Bring the checkouts a head reads up to origin's default branch before its turn (FIX-212): a project's head reads
   * its project's repositories, the global head every project's. One that cannot be moved is told in the turn's facts.
   * Null when none has an origin to follow, so the turn goes at once.
   */
  syncHeadCheckout(this: Heart, info: SessionInfo): Promise<void> | null {
    if (info.kind !== "head" && info.kind !== "global") return null;
    const repos = this.projects
      .list()
      .filter((p) => info.project === null || p.slug === info.project)
      .flatMap((p) =>
        p.repos.map((r) => ({
          name: info.project === null ? `${p.slug}/${r.name}` : r.name,
          path: r.path,
        })),
      )
      .filter((r) => hasOrigin(r.path));
    if (repos.length === 0) return null;
    return headCheckouts(this).sync(info.id, repos, { fetch: !this.connectivity.isOffline() });
  }

  /**
   * Sent to a head before a user message when there is something to tell: stuck cards and the outcome of its
   * confirmed actions. Where the full status lives is in its instructions.
   */
  headFacts(this: Heart, info: SessionInfo): string | undefined {
    if (info.kind !== "head" && info.kind !== "global") return undefined;
    const orphan = `none:${info.project ?? ""}`;
    const current = this.heads.get(info.project ?? "") === info.id;
    const notes = [
      ...(this.headNotes.get(info.id) ?? []),
      ...(current ? (this.headNotes.get(orphan) ?? []) : []),
      // Kept in the database until a current head takes them, so a restart never loses one (boros#1238).
      ...(current && info.project ? this.takePostmortemRequests(info.project, info.id) : []),
    ];
    this.headNotes.delete(info.id);
    if (current) this.headNotes.delete(orphan);
    const stuck = info.project
      ? this.status.summary(info.project, singleRepoProject(this, info.project))
      : "";
    const offline = this.connectivity.statusLine();
    const running = this.unfinishedActions(info.project, info.id, current);
    const stale = headCheckouts(this).take(info.id);
    if (!stuck && notes.length === 0 && !offline && running.length === 0 && stale.length === 0)
      return undefined;
    const lines = ["[boros facts, from the heart — not written by the user]"];
    if (offline) lines.push(offline);
    if (stale.length > 0)
      lines.push(
        `Checkouts boros left untouched, so what you read there may not be origin's code (told once):\n${stale.map((s) => `- ${s}`).join("\n")}`,
      );
    if (stuck && info.project)
      lines.push(`Stuck cards (details in ${join(this.status.dir(info.project), "cards.md")}):\n${stuck}`);
    if (notes.length > 0) lines.push(`Results of your actions:\n${notes.map((n) => `- ${n}`).join("\n")}`);
    if (running.length > 0)
      lines.push(
        `Your actions still running (each result reaches this chat when it ends; do not send them again):\n${running.map((n) => `- ${n}`).join("\n")}`,
      );
    return lines.join("\n");
  }

  /**
   * Tell a head something. With `sessionId` (the chat whose action it is about) only that chat hears it; without,
   * it is project-wide and goes to the project's current Boros Head (ADR 0027).
   */
  noteForHead(this: Heart, projectSlug: string | null, note: string, sessionId?: string): void {
    const target = sessionId ?? this.borosHeadId(projectSlug);
    const key = target ?? `none:${projectSlug ?? ""}`;
    this.headNotes.set(key, [...(this.headNotes.get(key) ?? []), note]);
    // Kept in the chat: results of background work (an adoption) must survive a reload.
    if (target) this.sessionMessage(projectSlug, target, note);
    else this.systemMessage(projectSlug, note);
  }

  /** The chat project-wide events go to: the live Boros Head, or after a restart the stored current one. */
  borosHeadId(this: Heart, projectSlug: string | null): string | undefined {
    return (
      this.heads.get(projectSlug ?? "") ??
      (projectSlug ? this.sessions.chats.currentBoros(projectSlug)?.sessionId : undefined)
    );
  }

  systemMessage(this: Heart, projectSlug: string | null, text: string, sessionId?: string): void {
    const headId = sessionId ?? this.borosHeadId(projectSlug);
    this.hub.publish(
      {
        type: "chat.message",
        message: {
          id: `sys-${Date.now()}-${Math.random()}`,
          sessionId: headId ?? "",
          role: "system",
          text,
          at: this.now().toISOString(),
        },
      },
      projectSlug,
    );
  }

  /** A message from the heart kept in a session's chat history. */
  sessionMessage(
    this: Heart,
    projectSlug: string | null,
    sessionId: string,
    text: string,
    role: "system" | "user" = "system",
  ): void {
    const message = this.storeMessage(sessionId, text, role);
    this.hub.publish({ type: "chat.message", message }, projectSlug);
  }

  /** Writes a message of the heart's into a session's chat history, telling no client: the caller does. */
  storeMessage(
    this: Heart,
    sessionId: string,
    text: string,
    role: "system" | "user" = "system",
  ): { id: string; sessionId: string; role: "system" | "user"; text: string; at: string } {
    const message = {
      id: randomUUID(),
      sessionId,
      role,
      text: this.d.settings.get().transcripts.maskSecrets ? maskSecrets(text) : text,
      at: this.now().toISOString(),
    };
    this.d.db.run(
      "INSERT INTO messages (id, session_id, role, text, at) VALUES (?, ?, ?, ?, ?)",
      message.id,
      message.sessionId,
      message.role,
      message.text,
      message.at,
    );
    return message;
  }

  /** Model switch from the chat selector (decision 34). */
  switchModel(this: Heart, sessionId: string, runtime: RuntimeId, tier: Tier): SessionInfo {
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    if (info.kind === "head") return this.reviveChat(sessionId, { runtime, tier });
    if (info.kind === "global")
      return this.head(info.project, { runtime, tier }, this.conversationOf(sessionId));
    throw new Error(
      "A running card switches model through a handoff: pause it (bask), then resume with another model.",
    );
  }
}

/** The action tool calls each head session made in its current turn, with their results (boros#1285). */
const turnActions = new WeakMap<Heart, Map<string, { key: number; done: Map<string, string> }>>();

/**
 * Run a head's action tool call once per turn: when the turn was carried to another AI after a quota refusal, an
 * action the first AI already ran is not run again, and the AI is told its earlier result instead. Results are kept
 * for the session's current turn only.
 */
async function onceInTurn(
  heart: Heart,
  sessionId: string,
  action: HeadAction | { tool: string; input: unknown },
  what: string,
  run: () => Promise<string>,
): Promise<string> {
  const turn = heart.sessions.turnKey(sessionId);
  const sessions = turnActions.get(heart) ?? new Map<string, { key: number; done: Map<string, string> }>();
  turnActions.set(heart, sessions);
  const known = sessions.get(sessionId);
  const kept = known && known.key === turn.key ? known : { key: turn.key, done: new Map<string, string>() };
  sessions.set(sessionId, kept);
  const id = JSON.stringify(action);
  const earlier = kept.done.get(id);
  if (turn.carried && earlier !== undefined)
    return `Not run again: the AI that started this turn already ran this ${what} before it ran out of quota. Its result: ${earlier}`;
  const result = await run();
  kept.done.set(id, result);
  return result;
}

/**
 * Whether the registered project `slug` has one repository, so its cards read `#12` (boros#848); false for a project
 * no longer registered.
 */
export function singleRepoProject(heart: Pick<Heart, "projects">, slug: string): boolean {
  const project = heart.projects.list().find((p) => p.slug === slug);
  return project ? isSingleRepo(project) : false;
}
