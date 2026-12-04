import { randomUUID } from "node:crypto";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import type {
  Card,
  CardStatus,
  Command,
  EventName,
  FeastState,
  Project,
  RuntimeId,
  SessionInfo,
  Tier,
} from "@boros/shared";
import { CatalogService } from "./catalog/service";
import type { CardsBackend } from "./core/backend";
import { Hub } from "./core/hub";
import type { Db } from "./db/database";
import { Economy } from "./feast/economy";
import { UsageTracker } from "./feast/usage";
import { Git } from "./git";
import { Notifier } from "./notifications/notifier";
import type { BorosPaths } from "./paths";
import { CardRunner } from "./pipeline/runner";
import { projectContext } from "./project/context";
import { References } from "./project/references";
import { CATALOG_SLUG, Projects } from "./projects";
import { Provisioner } from "./provisioning/provisioner";
import type { RuntimeAdapter } from "./runtimes/types";
import { decideParallelism, type LoadSignals } from "./scheduler/parallel";
import { effectiveRisk } from "./scheduler/risk";
import { parseScope } from "./scheduler/scope";
import { frozenContracts, pickBatch } from "./scheduler/select";
import { Instructions } from "./sessions/instructions";
import { SessionManager } from "./sessions/manager";
import { type HeadAction, parseActions } from "./sessions/protocol";
import type { SettingsStore } from "./settings/store";
import { maskSecrets } from "./transcripts/mask";

export interface HeartDeps {
  paths: BorosPaths;
  db: Db;
  settings: SettingsStore;
  backend: CardsBackend;
  adapters: Partial<Record<RuntimeId, RuntimeAdapter>>;
  /** GitHub access for provisioning new projects (hatch). Absent in tests. */
  github?: () => Promise<import("./github/github").GitHub>;
  /** Runtimes that passed `boros doctor`'s isolation test. */
  isolated?: (runtime: RuntimeId) => boolean;
  signals?: () => LoadSignals;
  now?: () => Date;
  /** Clone URL of a GitHub repository (tests point it to local folders). */
  referenceUrl?: (github: string) => string;
}

/**
 * The heart: composition root and control loop. Owns the heads, the scheduler tick, the Feast, Always Feasting,
 * commands and the privileged actions heads may request.
 */
export class Heart {
  readonly hub = new Hub();
  readonly projects: Projects;
  readonly sessions: SessionManager;
  readonly usage: UsageTracker;
  readonly notifier: Notifier;
  readonly runner: CardRunner;
  readonly instructions: Instructions;
  readonly references: References;
  readonly catalog: CatalogService;
  readonly economy: Economy;
  readonly provisioner: Provisioner;
  private running = new Map<string, Promise<unknown>>(); // key project/card
  private heads = new Map<string, string>(); // project slug ("" = global) -> session id
  private mergeChain: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private pendingActions = new Map<string, { project: string | null; action: HeadAction }>();

  constructor(private readonly d: HeartDeps) {
    this.projects = new Projects(d.paths.projectsFile);
    this.instructions = new Instructions(d.paths.brain);
    this.references = new References(d.paths.references, d.referenceUrl);
    this.catalog = new CatalogService({ dir: d.paths.catalog, db: d.db, github: d.github, now: this.now });
    this.notifier = new Notifier(d.db, this.hub, d.settings, d.paths.vapid, this.now);
    this.usage = new UsageTracker(
      d.db,
      this.hub,
      (e, t, b) => this.notify(e, t, b),
      () => d.settings.get().alwaysFeasting.weeklyReserve,
      this.now,
    );
    this.economy = new Economy({
      db: d.db,
      settings: d.settings,
      usage: this.usage,
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      now: this.now,
    });
    this.provisioner = new Provisioner({
      projects: this.projects,
      settings: d.settings,
      backend: d.backend,
      references: this.references,
      catalog: this.catalog,
      github: d.github,
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      now: this.now,
    });
    this.sessions = new SessionManager({
      db: d.db,
      hub: this.hub,
      settings: d.settings,
      adapters: d.adapters,
      transcriptsDir: d.paths.transcripts,
      usage: this.usage,
      isolated: d.isolated ?? (() => true),
      brainVersion: this.instructions.version(),
      now: this.now,
    });
    this.runner = new CardRunner({
      db: d.db,
      backend: d.backend,
      sessions: this.sessions,
      settings: d.settings,
      instructions: this.instructions,
      worktreesDir: d.paths.worktrees,
      references: this.references,
      catalogDir: d.paths.catalog,
      proposeToCatalog: async (p, c, l) => {
        await this.provisioner.proposeToCatalog(p, c, l);
      },
      recordMerge: (p, c, repoPath, firstPass) => this.catalog.recordMerge(p.slug, c.id, repoPath, firstPass),
      notify: (e, t, b, u) => this.notify(e, t, b, u),
      setCardStatus: (p, c, s) => this.setCardStatus(p, c, s),
      mergeLock: (fn) => this.mergeLock(fn),
      windowPct: () => this.economy.windowPct(),
      tell: (project, sessionId, text) => this.sessionMessage(project, sessionId, text),
    });
  }

  private now = (): Date => (this.d.now ?? (() => new Date()))();

  // ---------- lifecycle ----------

  start(tickMs = 5_000): void {
    this.notifier.markSleepStart();
    void this.recover().catch((e) => this.problem(e));
    this.timer = setInterval(() => void this.tick().catch((e) => this.problem(e)), tickMs);
  }

  /**
   * After a restart (upgrade, crash, reboot) nothing from the previous process is running: end its sessions,
   * release its leases and put its cards back in Ready so they run again from the default branch.
   */
  async recover(): Promise<string[]> {
    const ended = this.now().toISOString();
    this.d.db.run("UPDATE sessions SET state = 'ended', ended_at = ? WHERE state != 'ended'", ended);
    const leases = this.d.db.all<{ project: string; card_id: string }>("SELECT project, card_id FROM leases");
    this.d.db.run("DELETE FROM leases");
    const restarted: string[] = [];
    for (const l of leases) {
      const project = this.projects.list().find((p) => p.slug === l.project);
      if (!project) continue;
      const card = (await this.cards(project)).find((c) => c.id === l.card_id);
      if (!card || card.status === "done" || card.status === "cancelled") continue;
      await this.setCardStatus(project, card, "ready");
      restarted.push(`${project.slug}/${card.id}`);
      this.notify(
        "card.handoff",
        `${card.id} will start again`,
        "BOROS restarted while this card was running. It is back in Ready and starts again from the default branch.",
        `/p/${project.slug}/board`,
      );
    }
    return restarted;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  brainVersion(): string {
    return this.instructions.version();
  }

  // ---------- projects ----------

  async cards(project: Project): Promise<Card[]> {
    const cards = await this.d.backend.listCards(project);
    this.d.db.tx(() => {
      for (const c of cards) {
        this.d.db.run(
          "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project, id) DO UPDATE SET status = excluded.status, risk = excluded.risk, json = excluded.json, updated_at = excluded.updated_at",
          project.slug,
          c.id,
          c.status,
          c.risk,
          JSON.stringify(c),
          this.now().toISOString(),
        );
      }
    });
    return cards;
  }

  private async setCardStatus(project: Project, card: Card, status: CardStatus): Promise<void> {
    await this.d.backend.setStatus(project, card, status);
    this.hub.publish({ type: "card.updated", project: project.slug, cardId: card.id, status }, project.slug);
  }

  // ---------- heads ----------

  /** The BOROS chat of a project (or the global head when project is null). Created on first use. */
  head(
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
    const settings = this.d.settings.get();
    // After a restart the interview continues where it stopped: seed the new head with the previous one.
    if (!seed && !existing) seed = this.previousConversation(projectSlug);
    let info: SessionInfo;
    if (projectSlug === null) {
      info = this.sessions.start({
        project: null,
        kind: "global",
        role: "head",
        risk: null,
        title: "BOROS",
        cardId: null,
        cwd: this.d.paths.settingsRepo,
        level: "planner",
        instructions:
          this.instructions.global(this.projects.list()) +
          (seed ? `\n\n---\n\n## Conversation so far\n${seed}` : ""),
        readDirs: [
          ...this.projects.list().flatMap((p) => p.repos.map((r) => r.path)),
          this.d.paths.catalog,
          this.d.paths.references,
        ],
        skillDirs: [join(this.d.paths.brain, "skills")],
        allowWebSearch: true,
        override,
      });
    } else {
      const project = this.projects.get(projectSlug);
      const [main, ...others] = project.repos;
      if (!main) throw new Error(`project ${projectSlug} has no repository`);
      info = this.sessions.start({
        project: projectSlug,
        kind: "head",
        role: "head",
        risk: null,
        title: "BOROS",
        cardId: null,
        // The head runs in the project's main repository (read-only), so the runtime loads its own rules.
        cwd: main.path,
        level: "planner",
        instructions:
          this.instructions.head(
            project,
            settings,
            projectContext(project, this.catalog, this.d.paths.references),
          ) + (seed ? `\n\n---\n\n## Conversation so far\n${seed}` : ""),
        readDirs: [...others.map((r) => r.path), this.d.paths.catalog, this.d.paths.references],
        skillDirs: [join(this.d.paths.brain, "skills")],
        allowWebSearch: true,
        override,
      });
    }
    if (existing && override) this.sessions.end(existing);
    this.heads.set(key, info.id);
    return info;
  }

  private previousConversation(projectSlug: string | null): string | undefined {
    const last = this.d.db.get<{ id: string }>(
      `SELECT id FROM sessions WHERE kind = ? AND ${projectSlug === null ? "project IS NULL" : "project = ?"}
       ORDER BY started_at DESC LIMIT 1`,
      ...(projectSlug === null ? ["global"] : ["head", projectSlug]),
    );
    if (!last) return undefined;
    const text = this.sessions
      .messages(last.id)
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-30)
      .map((m) => `${m.role}: ${m.text}`)
      .join("\n");
    return text || undefined;
  }

  /** A message from the user in any chat tab. */
  async chat(sessionId: string, text: string): Promise<void> {
    this.d.db.kvSet("activity.last", this.now().toISOString());
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    if ((info.kind === "fang" || info.kind === "chew") && this.runner.deliverReply(sessionId, text)) return;
    if (info.kind === "fang" && info.state !== "ended") {
      // Steering inside the card's scope; scope changes are redirected by the fang protocol itself.
      void this.sessions.send(sessionId, text);
      return;
    }
    if (info.state === "ended") throw new Error("this chat has ended; it is in the Trail");
    const turn = await this.sessions.send(sessionId, text);
    await this.handleHeadOutput(info.project, turn.text);
  }

  /** Execute or queue the privileged actions a head requested. Sensitive ones wait for biometric approval. */
  private async handleHeadOutput(projectSlug: string | null, text: string): Promise<void> {
    const { actions, errors } = parseActions(text);
    for (const err of errors) this.systemMessage(projectSlug, `Action rejected: ${err}`);
    for (const action of actions) {
      if (action.action === "release" || action.action === "create_project") {
        const id = `${Date.now()}-${this.pendingActions.size}`;
        this.pendingActions.set(id, { project: projectSlug, action });
        this.notify(
          "head.question",
          "Approval needed",
          `${action.action} is waiting for your confirmation`,
          projectSlug ? `/p/${projectSlug}` : "/",
        );
        this.systemMessage(
          projectSlug,
          `"${action.action}" needs your confirmation (Face ID) in the approvals panel.`,
        );
        continue;
      }
      try {
        await this.execute(projectSlug, action);
      } catch (e) {
        this.systemMessage(
          projectSlug,
          `Action ${action.action} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  /** Everything waiting for the user's biometric approval: head actions and fangs' write requests. */
  listPendingActions() {
    return [
      ...[...this.pendingActions.entries()].map(([id, v]) => ({ id, ...v })),
      ...this.runner.pendingWrites().map((request) => ({
        id: request.id,
        project: request.project,
        action: { action: "write_request" as const, request },
      })),
    ];
  }

  async approveAction(id: string): Promise<void> {
    if (this.runner.decideWrite(id, { kind: "approved" })) return;
    const pending = this.pendingActions.get(id);
    if (!pending) throw new Error("no such pending action");
    this.pendingActions.delete(id);
    await this.execute(pending.project, pending.action);
  }

  /** The user refused a fang's write request: nothing is written and the fang is told. */
  rejectAction(id: string): void {
    if (!this.runner.decideWrite(id, { kind: "rejected" })) throw new Error("no such pending write request");
  }

  private async execute(projectSlug: string | null, action: HeadAction): Promise<void> {
    switch (action.action) {
      case "create_cards": {
        // A project chat may only target its own project, or the catalog (milk proposals).
        const target = action.project ?? projectSlug;
        if (!target) throw new Error("cards belong to a project");
        if (target !== projectSlug && target !== CATALOG_SLUG)
          throw new Error(`a chat can only create cards in its own project or in ${CATALOG_SLUG}`);
        const project = this.projects.get(target);
        const created: string[] = [];
        for (const c of action.cards) {
          const card: Card = {
            ...c,
            project: target,
            status: "ready",
            createdAt: this.now().toISOString(),
          };
          const withRisk = { ...card, risk: effectiveRisk(card, target) };
          const saved = await this.d.backend.createCard(project, withRisk);
          created.push(`${saved.id}${saved.issue ? ` (#${saved.issue.number})` : ""}`);
        }
        this.systemMessage(
          projectSlug,
          `Created ${created.length} card(s)${target !== projectSlug ? ` in ${target}` : ""}: ${created.join(", ")}`,
        );
        return;
      }
      case "fetch_reference": {
        const note = await this.provisioner.fetchReference(action);
        this.systemMessage(projectSlug, note);
        const headId = this.heads.get(projectSlug ?? "");
        if (headId) {
          const turn = await this.sessions.send(headId, note, "heart");
          await this.handleHeadOutput(projectSlug, turn.text);
        }
        return;
      }
      case "release": {
        if (!projectSlug) throw new Error("releases belong to a project");
        const project = this.projects.get(projectSlug);
        for (const repo of project.repos) {
          const git = new Git(repo.path);
          await git.run("tag", action.version);
          if ((await git.tryRun("remote", "get-url", "origin")).ok)
            await git.tryRun("push", "origin", action.version);
        }
        this.systemMessage(projectSlug, `Released ${action.version}.`);
        return;
      }
      case "register_project": {
        this.provisioner.registerProject(action);
        this.systemMessage(null, `Project ${action.slug} adopted. Its repositories were not touched.`);
        return;
      }
      case "create_project": {
        const project = await this.provisioner.createProject(action);
        this.systemMessage(
          null,
          `Project ${project.slug} created: ${project.repos.map((r) => r.github).join(", ")}.`,
        );
        return;
      }
    }
  }

  private systemMessage(projectSlug: string | null, text: string): void {
    const headId = this.heads.get(projectSlug ?? "");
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
  private sessionMessage(projectSlug: string, sessionId: string, text: string): void {
    const message = {
      id: randomUUID(),
      sessionId,
      role: "system" as const,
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
    this.hub.publish({ type: "chat.message", message }, projectSlug);
  }

  // ---------- commands ----------

  async command(projectSlug: string | null, command: Command, arg?: string): Promise<string> {
    this.d.db.kvSet("activity.last", this.now().toISOString());
    const project = projectSlug ? this.projects.get(projectSlug) : null;
    switch (command) {
      case "bite": {
        if (!project) throw new Error("bite needs a project");
        const cards = await this.cards(project);
        const target = arg ? cards.find((c) => c.id === arg.replace(/^#/, "")) : this.pick(cards, () => true);
        if (!target)
          return "No card is ready: they are all blocked, waiting on decisions or the board is empty.";
        if (target.status !== "ready") return `${target.id} is ${target.status}, not ready.`;
        this.launch(project, target);
        return `Next: ${target.id} ${target.title} (${target.type}, ${target.version}).`;
      }
      case "eat":
        if (!project) throw new Error("eat needs a project");
        this.economy.setEat(project.slug, "eating", arg ?? null);
        this.notify("eat.started", `Eating ${project.slug}`, "Executing ready cards", `/feast`);
        await this.tick();
        return `Eating ${project.slug}. Follow it in the Feast.`;
      case "bask":
        if (!project) throw new Error("bask needs a project");
        this.economy.setEat(project.slug, "paused", "bask");
        return "Paused: running cards finish, no new card starts.";
      case "rattle":
        return project ? this.rattle(project) : this.rattleAll();
      case "shed":
      case "evolve":
      case "strike":
      case "milk":
      case "hatch":
      case "coil": {
        const head = this.head(projectSlug);
        void this.chat(head.id, `Run the \`${command}\` skill${arg ? ` with: ${arg}` : ""}.`);
        return `Started ${command} in the BOROS chat.`;
      }
    }
  }

  private async rattle(project: Project): Promise<string> {
    const cards = await this.cards(project);
    const by = (s: CardStatus) => cards.filter((c) => c.status === s);
    const lines = [
      `${project.name}: ${by("ready").length} ready · ${by("in_progress").length + by("review").length} running · ${by("needs_decision").length} need you · ${by("blocked").length} blocked · ${by("done").length} done`,
      ...by("needs_decision").map((c) => `- needs you: ${c.id} ${c.title}`),
      ...by("blocked").map((c) => `- blocked: ${c.id} ${c.title}`),
      ...by("awaiting_approval").map((c) => `- awaiting approval: ${c.id} ${c.title}`),
    ];
    return lines.join("\n");
  }

  private async rattleAll(): Promise<string> {
    const lines = await Promise.all(
      this.projects.list().map((p) => this.rattle(p).then((r) => r.split("\n")[0])),
    );
    return lines.join("\n") || "No projects yet. Say what you want to build, or use hatch / coil.";
  }

  private pick(cards: Card[], filter: (c: Card) => boolean): Card | undefined {
    const leased = this.d.db
      .all<{ scopes: string }>("SELECT scopes FROM leases")
      .flatMap((r) => JSON.parse(r.scopes) as Array<{ repo: string; glob: string }>);
    return pickBatch({ cards, frozenContracts: frozenContracts(cards), leased }, 1, filter)[0];
  }

  private launch(project: Project, card: Card): void {
    const key = `${project.slug}/${card.id}`;
    if (this.running.has(key)) return;
    // Lease the write scope synchronously so the same tick cannot pick an overlapping card.
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
      this.now().toISOString(),
    );
    const p = this.runner
      .run(project, card)
      .catch((e) => this.problem(e, `${card.id}`))
      .finally(() => {
        this.running.delete(key);
        void this.tick().catch(() => {});
      });
    this.running.set(key, p);
  }

  private async mergeLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mergeChain.then(fn, fn);
    this.mergeChain = next.catch(() => {});
    return next;
  }

  // ---------- the loop: the economy decides, the heart starts agents ----------

  todayWeAreFeasting(): boolean {
    return this.economy.todayWeAreFeasting();
  }

  setTodayWeAreFeasting(on: boolean): void {
    this.economy.setTodayWeAreFeasting(on);
  }

  private signals(): LoadSignals {
    if (this.d.signals) return this.d.signals();
    return {
      cpu: Math.min(1, (loadavg()[0] ?? 0) / Math.max(1, cpus().length)),
      memory: 1 - freemem() / totalmem(),
      rateLimitedRecently: this.usage.rateLimitedRecently(),
      mergeQueue: 0,
    };
  }

  private runningIn(project: string): string[] {
    return [...this.running.keys()]
      .filter((k) => k.startsWith(`${project}/`))
      .map((k) => k.split("/")[1] as string);
  }

  /** The control loop: the economy's stop/resume and Always Feasting, then fill free agent slots by fair share. */
  async tick(): Promise<FeastState> {
    const s = this.d.settings.get();
    const projects = this.projects.list();
    const slugs = projects.map((p) => p.slug);
    const plan = this.economy.assess(slugs, this.running.size);

    const cardsBy = new Map<string, Card[]>();
    for (const p of projects)
      if (this.economy.hungry(p.slug)) cardsBy.set(p.slug, await this.cards(p).catch(() => []));
    const startableIn = (slug: string) =>
      this.pick(cardsBy.get(slug) ?? [], this.economy.eligible(slug)) !== undefined;
    const states = this.economy.states(slugs, startableIn);

    const leased = this.d.db
      .all<{ scopes: string }>("SELECT scopes FROM leases")
      .flatMap((r) => JSON.parse(r.scopes) as Array<{ repo: string; glob: string }>);
    const startable = states
      .filter((x) => x.eating)
      .reduce((sum, x) => {
        const cards = cardsBy.get(x.project) ?? [];
        const input = { cards, frozenContracts: frozenContracts(cards), leased };
        return sum + pickBatch(input, s.scheduler.maxAgents, this.economy.eligible(x.project)).length;
      }, 0);
    const decision = decideParallelism(this.running.size, startable, this.signals(), s.scheduler);

    let slots = decision.allowed - this.running.size;
    while (slots > 0) {
      const slug = this.economy.next(states);
      if (!slug) break;
      const st = states.find((x) => x.project === slug);
      const card = this.pick(cardsBy.get(slug) ?? [], this.economy.eligible(slug));
      if (!st) break;
      if (!card) {
        st.hasStartable = false;
        continue;
      }
      this.launch(projects.find((p) => p.slug === slug) as Project, card);
      cardsBy.set(
        slug,
        (cardsBy.get(slug) ?? []).map((c) => (c.id === card.id ? { ...c, status: "in_progress" } : c)),
      );
      st.cost += 0.000001; // avoid starving others within the same tick
      st.hasStartable = startableIn(slug);
      slots--;
    }

    this.economy.finish(slugs, (p) => this.runningIn(p).length > 0, states);
    await this.notifier.maybeSendSummary();
    const feast = this.economy.view(
      states,
      (p) => this.runningIn(p),
      { running: this.running.size, allowed: decision.allowed, limitedBy: decision.limitedBy },
      plan,
    );
    this.hub.publish({ type: "feast.updated", feast });
    return feast;
  }

  /** Card keys currently executing (project/card). */
  runningCards(): string[] {
    return [...this.running.keys()];
  }

  /** Wait for every running card (tests). */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running.values()]);
  }

  // ---------- notifications ----------

  notify(event: EventName, title: string, body: string, url?: string): void {
    void this.notifier.emit(event, title, body, url).catch(() => {});
  }

  private problem(e: unknown, where = "heart"): void {
    const message = e instanceof Error ? e.message : String(e);
    this.notify("heart.problem", `Problem in ${where}`, message.slice(0, 300));
  }

  /** Scopes leased right now (for the UI). */
  leases(): Array<{ project: string; card: string; scopes: string[] }> {
    return this.d.db
      .all<{ project: string; card_id: string; scopes: string }>("SELECT * FROM leases")
      .map((r) => ({
        project: r.project,
        card: r.card_id,
        scopes: (JSON.parse(r.scopes) as Array<{ repo: string; glob: string }>).map(
          (x) => `${x.repo}:${x.glob}`,
        ),
      }));
  }

  /** Model switch from the chat selector (decision 34). */
  switchModel(sessionId: string, runtime: RuntimeId, tier: Tier): SessionInfo {
    const info = this.sessions.get(sessionId);
    if (!info) throw new Error("unknown session");
    if (info.kind === "head" || info.kind === "global") {
      const summary = this.sessions
        .messages(sessionId)
        .filter((m) => m.role === "user" || m.role === "assistant")
        .slice(-30)
        .map((m) => `${m.role}: ${m.text}`)
        .join("\n");
      return this.head(info.project, { runtime, tier }, summary);
    }
    throw new Error(
      "A running card switches model through a handoff: pause it (bask), then resume with another model.",
    );
  }

  static scopeLabel(scope: string, repo: string): string {
    const s = parseScope(scope, repo);
    return `${s.repo}:${s.glob}`;
  }
}
