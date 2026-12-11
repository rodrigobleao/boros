import type { CardStatus, FeastState, Project } from "@boros/shared";
import type { Refuse } from "../events/system";
import type { Heart } from "../heart";
import { describePreflight, preflight, unproducedContracts, unproducedReason } from "../scheduler/preflight";
import { queueLines } from "../scheduler/ready-queue";
import { blockers, frozenContracts } from "../scheduler/select";
import { HEART_CARD, type HeartCommand } from "./support";

/** What to do about a card that is not Ready, for a refused bite. */
function notReadyNext(id: string, status: CardStatus): string {
  switch (status) {
    case "blocked":
      return `Retry it (\`boros retry ${id}\`), then bite it again.`;
    case "needs_decision":
      return `Answer its question (\`boros reply ${id} …\`); it continues by itself.`;
    case "backlog":
      return `Lick it to make it Ready (\`lick ${id}\` in a chat), then bite it again.`;
    case "done":
    case "cancelled":
      return "Nothing is left to run: create a new card for more work.";
    default:
      return "It is already under way: follow it on the board.";
  }
}

/** Commands the user and the heads send: eat, bite, bask, rattle and the rest. */
export class HeartCommands {
  // ---------- commands ----------

  async command(
    this: Heart,
    projectSlug: string | null,
    command: HeartCommand,
    arg?: string,
    actor: "user" | "head" = "user",
  ): Promise<string> {
    // resumeQuota records itself: the CLI also calls it directly.
    if (command === "resume") {
      if (!projectSlug) throw new Error("resume needs a project");
      return this.resumeQuota(projectSlug, actor);
    }
    return this.systemEvents.command(
      { project: this.eventProject(projectSlug), actor, command },
      (refuse, about) => this.runCommand(projectSlug, command, arg, refuse, about),
    );
  }

  /** The project an event names: only a registered slug, never whatever the caller typed. */
  eventProject(this: Heart, slug: string | null): string {
    return this.projects.list().find((p) => p.slug === slug)?.slug ?? "";
  }

  /** What `command` does; `refuse` marks a reply that did nothing, `about` names the card a bite picked. */
  async runCommand(
    this: Heart,
    projectSlug: string | null,
    command: Exclude<HeartCommand, "resume">,
    arg: string | undefined,
    refuse: Refuse,
    about: (card: string) => void,
  ): Promise<string> {
    this.d.db.kvSet("activity.last", this.now().toISOString());
    const project = projectSlug ? this.projects.get(projectSlug) : null;
    switch (command) {
      case "bite": {
        if (!project) throw new Error("bite needs a project");
        const cards = await this.cards(project);
        // With main red, its fix is the next card (FIX-110).
        const fix = cards.find((c) => c.status === "ready" && this.mainFixes(project.slug).includes(c.id));
        const target = arg
          ? cards.find((c) => c.id === arg.replace(/^#/, ""))
          : (fix ?? this.pick(cards, () => true));
        if (!target && arg)
          return refuse(
            `${arg} is not a card of ${project.slug}. Check the id on the board or with rattle, then bite it again.`,
          );
        if (!target) {
          const safety = this.safetyHold(project.slug, false);
          if (safety) return refuse(`No card can start: ${safety}.`);
          // Ready cards that only main's incident holds: say so rather than "no card is ready" (FIX-110).
          const heldBy = cards
            .filter((c) => c.status === "ready")
            .map((c) => this.mainHold(project.slug, c))
            .find((h) => h !== null);
          if (heldBy)
            return refuse(
              `No card can start yet: ${heldBy}. Follow the fix on the board, or eat ${project.slug}: the other cards start once main is green.`,
            );
        }
        if (!target)
          return refuse(
            "No card is ready: they are all blocked, waiting on decisions or the board is empty. Rattle says why for each; retry a blocked card or answer the decisions, then bite again.",
          );
        about(target.id);
        if (target.status !== "ready")
          return refuse(
            `${target.id} is ${target.status}, not ready. ${notReadyNext(target.id, target.status)}`,
          );
        const unproduced = unproducedContracts(cards).get(target.id);
        if (unproduced)
          return refuse(
            `${target.id} cannot start: ${unproducedReason(unproduced)}. Add a card that produces it, or remove it from what ${target.id} consumes, then bite it again.`,
          );
        // A card named by id waits for the same things as one the scheduler picks.
        const waits = blockers(target, new Map(cards.map((c) => [c.id, c])), frozenContracts(cards));
        if (waits.length > 0)
          return refuse(
            `${target.id} cannot start yet: it waits for ${waits.join(", ")}. Bite those first, or eat ${project.slug}: it starts once they are done.`,
          );
        if (this.editing.has(`${project.slug}/${target.id}`))
          return refuse(`${target.id} is being edited: try again in a moment.`);
        // A kill switch or an open circuit breaker holds the project's cards (HEART-36).
        const safety = this.safetyHold(project.slug, false);
        if (safety) {
          const next = this.safety.killReason(project.slug)
            ? `Release it with \`boros revive${this.safety.kill.global() ? "" : ` ${project.slug}`}\``
            : `Wait for its half-open try, or close the breaker (POST /api/safety/breakers/${project.slug}/close)`;
          return refuse(`${target.id} cannot start: ${safety}. ${next}, then bite it again.`);
        }
        // Main is red: nothing but its fix starts (FIX-110).
        const held = this.mainHold(project.slug, target);
        if (held) {
          const next = fix ? `Bite ${fix.id} to fix main now, or eat ${project.slug}` : `Eat ${project.slug}`;
          return refuse(
            `${target.id} cannot start yet: ${held}. ${next}: ${target.id} starts once main is green.`,
          );
        }
        // Files reserved for a card that waited longer are not taken by a bite either (FIX-99); a red main's fix takes
        // them anyway, since every card waits on it (FIX-110).
        const eligible = this.economy.eligible(project.slug);
        const reserved =
          arg && !this.mainFixes(project.slug).includes(target.id)
            ? this.reservedReason(cards, target.id, (c) => c.id === target.id || eligible(c))
            : null;
        if (reserved)
          return refuse(
            `${target.id} cannot start yet: ${reserved}. Bite it again once they are free, or eat ${project.slug} to start it then.`,
          );
        if (this.updater.holding())
          return refuse(`${target.id} waits: ${this.updateStatus()} Bite it again after the restart.`);
        // Offline, nothing new starts (FIX-77).
        const offline = this.connectivity.statusLine();
        if (offline) return refuse(`${target.id} waits: ${offline} Bite it again once boros is back online.`);
        this.launch(project, target);
        return `Next: ${target.id} ${target.title} (${target.type}, ${target.version}).`;
      }
      case "eat": {
        if (!project) throw new Error("eat needs a project");
        // Check the queue first (pure, no tokens). A problem skips only the cards it names: every other card runs
        // (principle 1), so eat never refuses the whole project.
        const check = describePreflight(preflight(await this.cards(project)));
        this.economy.setEat(project.slug, "eating", arg ?? null);
        this.runs.start(project.slug, "eat");
        this.notify("eat.started", `Eating ${project.slug}`, "Executing ready cards", `/feast`);
        const reply = await this.eatReply(project, await this.tick());
        return [
          reply,
          ...(check.problems.length > 0
            ? ["Skipped until fixed (every other card runs):", ...check.problems.map((p) => `- ${p}`)]
            : []),
          ...(check.warnings.length > 0 ? ["Warning:", ...check.warnings.map((w) => `- ${w}`)] : []),
        ].join("\n");
      }
      case "bask":
        if (!project) throw new Error("bask needs a project");
        this.economy.setEat(project.slug, "paused", "bask");
        return "Paused: running cards finish, no new card starts.";
      case "rattle":
        return project ? this.rattle(project) : this.rattleAll();
      case "lick": {
        if (!project) throw new Error("lick all needs a project");
        const words = (arg ?? "all").trim().toLowerCase().split(/\s+/);
        if (words[0] === "stop" && words.length === 1) return this.interviews.stop(project.slug);
        if (words[0] === "all" && words.length <= 2) {
          const lane = words[1] ?? "near-term";
          if (lane === "near-term" || lane === "long-term") return this.interviews.start(project.slug, lane);
        }
        return refuse(
          "lick takes `all`, `all long-term` or `stop`. To interview one card, write `lick <ID>` in a chat.",
        );
      }
      case "shed":
      case "evolve":
      case "strike":
      case "milk":
      case "hatch":
      case "coil": {
        const head = this.head(projectSlug);
        void this.chat(head.id, `Run the \`${command}\` skill${arg ? ` with: ${arg}` : ""}.`);
        return `Started ${command} in the boros chat.`;
      }
    }
  }

  /** What eat did: the cards now running, or why none could start. */
  async eatReply(this: Heart, project: Project, feast: FeastState): Promise<string> {
    const running = feast.projects.find((p) => p.project === project.slug)?.running ?? [];
    if (running.length > 0)
      return `Eating ${project.slug}: running ${running.join(", ")}. Each one has its tab under Fangs.`;
    const ready = (await this.cards(project)).filter((c) => c.status === "ready" && !HEART_CARD.test(c.id));
    const why = this.updater.holding()
      ? this.updateStatus()
      : feast.limitedBy
        ? `the machine or the provider is limiting agents (${feast.limitedBy}). They start as soon as it eases.`
        : ready.length === 0
          ? "no card is ready."
          : `${ready.length} card(s) are ready, but none can start now: they wait on dependencies or contracts, or for files running cards write (rattle says why for each).`;
    return `Eating ${project.slug}, but nothing started: ${why}`;
  }

  async rattle(this: Heart, project: Project): Promise<string> {
    const cards = await this.cards(project);
    const by = (s: CardStatus) => cards.filter((c) => c.status === s);
    const unproduced = unproducedContracts(cards);
    const lines = [
      `${project.name}: ${by("ready").length} ready · ${by("in_progress").length + by("review").length + by("merging").length} running · ${by("needs_decision").length} need you · ${by("blocked").length} blocked · ${by("done").length} done`,
      ...by("needs_decision").map((c) => `- needs you: ${c.id} ${c.title}`),
      ...by("blocked").map((c) => `- blocked: ${c.id} ${c.title}`),
      ...by("awaiting_approval").map((c) => `- awaiting approval: ${c.id} ${c.title}`),
      // Every card produces, whatever its status: only the Ready cards that are skipped are listed.
      // Cards a restart interrupted wait to resume like Ready ones (HEART-22).
      ...this.asPlanned(project.slug, cards)
        .filter((c) => c.status === "ready")
        .flatMap((c) => {
          const missing = unproduced.get(c.id);
          if (missing) return [`- skipped: ${c.id}: ${unproducedReason(missing)}`];
          const scope = this.scopeWaits.reason(project.slug, c.id);
          return scope ? [`- waits: ${c.id}: ${scope}`] : [];
        }),
      ...queueLines(this.queueOf(project.slug, cards)),
      ...this.migrationLines(project.slug),
    ];
    const machine = this.machineStatus();
    return [...lines, ...(machine ? [`- ${machine}`] : []), `- ${this.diskStatus()}`].join("\n");
  }

  async rattleAll(this: Heart): Promise<string> {
    const lines = await Promise.all(
      this.projects.list().map(async (p) => {
        const [summary] = (await this.rattle(p)).split("\n");
        const [migration] = this.migrationLines(p.slug);
        return migration ? `${summary}\n${migration}` : summary;
      }),
    );
    const machine = this.machineStatus();
    if (lines.length === 0) return "No projects yet. Say what you want to build, or use hatch / coil.";
    return [...lines, ...(machine ? [machine] : []), this.diskStatus()].join("\n");
  }

  // ---------- the loop: the economy decides, the heart starts agents ----------

  todayWeAreFeasting(this: Heart): boolean {
    return this.economy.todayWeAreFeasting();
  }

  setTodayWeAreFeasting(this: Heart, on: boolean): void {
    this.economy.setTodayWeAreFeasting(on);
  }
}
