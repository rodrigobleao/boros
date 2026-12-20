import {
  type BiteAnswer,
  type Card,
  type CardStatus,
  type FeastState,
  isAmbiguousCardRef,
  type OperatorAction,
  type OperatorResult,
  type Project,
  type Resolution,
  type SelfConsumptionMode,
} from "@boros/shared";
import { MAIN_INFRA_HOLD } from "../ci/main-health";
import type { Refuse } from "../events/system";
import { eatLockedReason } from "../feast/economy";
import type { Heart } from "../heart";
import { describePreflight, preflight, unproducedContracts, unproducedReason } from "../scheduler/preflight";
import { longTermHolds, longTermReason } from "../scheduler/promotion";
import { queueLines } from "../scheduler/ready-queue";
import { blockers, frozenContracts } from "../scheduler/select";
import { describeOperatorAction, HEART_CARD, type HeartCommand } from "./support";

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

/** The commands that set a project's eat state: the user's, never changed by an automatic action (FIX-232). */
const EAT_COMMANDS = new Set<string>(["eat", "bask", "resume"]);

/** The setting that switches self-consumption off and on (boros#1204). */
export const SELF_CONSUMPTION_MODE = "selfConsumption.mode";

/**
 * Why a head's set_setting may not switch self-consumption now, or null (boros#1204). Like the eat state (FIX-232),
 * the switch is the user's: a head turns it off or on only when the user asked for it in that chat, never on an
 * automatic turn. Any other setting, and a change that leaves the mode alone, passes.
 */
export function selfConsumptionHold(path: string, value: unknown, asked: boolean): string | null {
  if (asked) return null;
  const switches =
    path === SELF_CONSUMPTION_MODE ||
    (path === "selfConsumption" && typeof value === "object" && value !== null && "mode" in value);
  return switches
    ? "a head may switch self-consumption only when the user asks for it in that chat: the switch is the user's, and an automatic turn never changes it. Tell the user what you would do and why instead"
    : null;
}

/** Commands the user and the heads send: eat, bite, bask, rattle and the rest. */
export class HeartCommands {
  // ---------- commands ----------

  /**
   * `asked`: for a head's command, whether the user asked for it in that chat (the head's current turn answers the
   * user's message, or the user tapped the command). Without it a head never eats, basks or resumes (FIX-232).
   */
  async command(
    this: Heart,
    projectSlug: string | null,
    command: HeartCommand,
    arg?: string,
    actor: "user" | "head" = "user",
    asked = false,
  ): Promise<string> {
    const held = this.eatStateHold(projectSlug, command, actor, asked);
    if (held)
      return this.systemEvents.command(
        { project: this.eventProject(projectSlug), actor, command },
        async (refuse) => refuse(held),
      );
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

  /**
   * Run an operator action (ADR 0043, HEART-77) on the same path as the CLI's commands: eat, bite, bask and resume run
   * what `boros eat|bite|bask|resume` run, and the lick all queue's actions what its controls do. A failed precondition
   * (an unknown project or card, a card that is not Ready, nothing to pause or resume) refuses it with the reason and
   * changes nothing. What it changed goes in the undo log with its reason, and so in the digest, unless `audit` is
   * false (an undo, recorded on the entry it takes back).
   */
  async operate(
    this: Heart,
    chatProject: string | null,
    action: OperatorAction,
    actor: "user" | "head" = "head",
    audit = true,
    /** Whether the user asked for it in the head's chat (FIX-232); a user's own action needs no ask. */
    asked = false,
  ): Promise<OperatorResult> {
    const refused = (why: string): OperatorResult => ({ ok: false, refused: why });
    const slug = action.project ?? chatProject;
    if (!slug) return refused(`${action.action} needs a project`);
    if (chatProject && action.project && action.project !== chatProject)
      return refused(`a chat of ${chatProject} cannot operate ${action.project}`);
    const project = this.projects.list().find((p) => p.slug === slug);
    if (!project) return refused(`${slug} is not a project of boros`);
    const done = await this.operation(project, action, actor, asked);
    if ("refused" in done) return refused(done.refused);
    if (!audit) return { ok: true, changes: done.changes, undo: null };
    const entry = this.audit(
      project.slug,
      done.subject,
      action.action,
      describeOperatorAction({ ...action, project: project.slug }),
      null,
    );
    return { ok: true, changes: done.changes, undo: entry.id };
  }

  /** What an operator action does to its project; `subject` is what its undo entry is about (a card, or the project). */
  async operation(
    this: Heart,
    project: Project,
    action: OperatorAction,
    actor: "user" | "head",
    asked = false,
  ): Promise<{ changes: string; subject: string } | { refused: string }> {
    const slug = project.slug;
    const of = (changes: string, subject = slug) => ({ changes, subject });
    const command = { eat: "eat", bask: "bask", resume_quota: "resume" } as const;
    const held =
      action.action in command
        ? this.eatStateHold(slug, command[action.action as keyof typeof command], actor, asked)
        : null;
    if (held) return { refused: held };
    switch (action.action) {
      case "eat": {
        if (this.economy.eatState(slug).state === "eating") return { refused: `${slug} is already eating` };
        return this.commandOf(project, "eat", actor, of);
      }
      case "bask": {
        if (this.economy.eatState(slug).state !== "eating")
          return { refused: `${slug} is not eating: there is nothing to bask` };
        return this.commandOf(project, "bask", actor, of);
      }
      case "resume_quota":
        return this.commandOf(project, "resume", actor, of);
      case "bite": {
        const found = this.cardByRef(slug, await this.cards(project), action.card);
        if (!found.ok) return { refused: `${action.card} is not a card of ${slug}: ${found.reason}` };
        const card = found.card;
        if (card.status !== "ready")
          return {
            refused: `${card.id} is ${card.status}, not ready. ${notReadyNext(card.id, card.status)}`,
          };
        const answer = await this.bite(slug, card.id, actor);
        return answer.outcome === "refused" ? { refused: answer.text } : of(answer.text, card.id);
      }
      case "pause_interviews":
      case "resume_interviews": {
        const change =
          action.action === "pause_interviews"
            ? this.interviews.pauseQueue(slug)
            : this.interviews.resumeQueue(slug);
        return change.ok ? of(change.changes) : { refused: change.refused };
      }
      case "skip_interview":
      case "requeue_interview": {
        // The queue keeps cards by their own id: `#12` names the same entry.
        const found = this.cardByRef(slug, await this.cards(project), action.card);
        const id = found.ok ? found.card.id : action.card;
        const change =
          action.action === "skip_interview"
            ? this.interviews.skipEntry(slug, id)
            : this.interviews.requeueEntry(slug, id);
        return change.ok ? of(change.changes, id) : { refused: change.refused };
      }
    }
  }

  /** Run eat, bask or resume as the CLI does, telling a refused reply apart. */
  async commandOf(
    this: Heart,
    project: Project,
    command: "eat" | "bask" | "resume",
    actor: "user" | "head",
    of: (changes: string) => { changes: string; subject: string },
  ): Promise<{ changes: string; subject: string } | { refused: string }> {
    const said: { refused: string | null } = { refused: null };
    const mark =
      (refuse: Refuse): Refuse =>
      (why) => {
        said.refused = why;
        return refuse(why);
      };
    const subject = { project: project.slug, actor, command };
    const text =
      command === "resume"
        ? await this.systemEvents.command(subject, (refuse) => this.runResume(project.slug, mark(refuse)))
        : await this.systemEvents.command(subject, (refuse, about) =>
            this.runCommand(project.slug, command, undefined, mark(refuse), about),
          );
    return said.refused !== null ? { refused: said.refused } : of(text);
  }

  /**
   * Switch self-consumption off or on for the CLI (boros#1204): the same validated, audited change as a head's
   * set_setting of `selfConsumption.mode`, under boros's own project. The tick reads the mode each time, so the
   * switch applies at the next tick: off starts no card by itself (running cards finish, an eat goes on), on starts
   * the dispatchable cards again.
   */
  async switchSelfConsumption(this: Heart, mode: SelfConsumptionMode, reason?: string): Promise<string> {
    if (this.d.settings.get().selfConsumption.mode === mode)
      return `Self-consumption is already ${mode}: nothing changed.`;
    await this.heartAction(
      null,
      {
        action: "set_setting",
        path: SELF_CONSUMPTION_MODE,
        value: mode,
        reason: reason ?? `boros self-consumption ${mode}`,
      },
      undefined,
    );
    return mode === "on"
      ? "Self-consumption is on: from the next tick, boros starts the dispatchable cards by itself."
      : "Self-consumption is off: from the next tick, no card starts by itself; running cards finish and eats go on.";
  }

  /**
   * Why `command` may not change the project's eat state now, or null (FIX-232). The eat state is the user's: a head
   * eats, basks or resumes only when the user asked for it in that chat, never on an automatic turn (a detector's
   * wake-up, a command's report, an interview). An eat-locked project's eat is turned on by no one.
   */
  eatStateHold(
    this: Heart,
    projectSlug: string | null,
    command: string,
    actor: "user" | "head",
    asked: boolean,
  ): string | null {
    if (!projectSlug || !EAT_COMMANDS.has(command)) return null;
    if (actor === "head" && !asked)
      return `a head may ${command} ${projectSlug} only when the user asks for it in that chat: the eat state is the user's, and an automatic turn never changes it. Tell the user what you would do and why instead`;
    if (!this.economy.locked(projectSlug)) return null;
    // A locked project's eat is never turned on; bask (turning it off) and resuming cards paused for quota still run.
    const eat = this.economy.eatState(projectSlug);
    if (command === "eat" || (command === "resume" && eat.state === "paused" && eat.reason === "usage"))
      return eatLockedReason(projectSlug);
    return null;
  }

  /**
   * Did the user ask for what the head does now in this chat (FIX-232)? True when the head's turn being acted on
   * answers a message of the user's. A turn the heart started (a detector's wake-up, a command's report, an
   * interview) answers a message of the heart's.
   *
   * Who started a turn is what the session manager recorded when it was sent (HEART-133), never a guess from the
   * chat: an action tool runs before the head's reply is kept, and the heart's own notes (a failed, refused or
   * skipped action) land in the chat between the actions of one turn. `turn` says which turn is acted on: the one
   * that `ended` (its reply's blocks) or the one `running` (a tool called in it). A batch asks once, when it opens,
   * and keeps the answer for all its actions, also across a restart.
   */
  userAskedIn(this: Heart, sessionId: string | undefined, turn: "ended" | "running" = "ended"): boolean {
    if (!sessionId) return false;
    const ended = this.sessions.turnSource(sessionId, "ended");
    if (turn === "running") {
      // No turn of this process to go by (boros restarted under it): the eat state stays as the user left it.
      return (this.sessions.turnSource(sessionId, "running") ?? ended) === "user";
    }
    if (ended) return ended === "user";
    // A reply of before a restart: the message before the head's latest reply, its tool calls aside.
    const messages = this.sessions.messages(sessionId);
    let i = messages.length - 1;
    while (i >= 0 && messages[i]?.role !== "assistant") i--;
    while (i >= 0 && (messages[i]?.role === "assistant" || messages[i]?.role === "tool")) i--;
    return i >= 0 && messages[i]?.role === "user";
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
        return (await this.biteCard(project, arg, refuse, about)).text;
      }
      case "eat": {
        if (!project) throw new Error("eat needs a project");
        if (this.economy.locked(project.slug)) return refuse(eatLockedReason(project.slug));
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

  /**
   * A bite with what it did (FIX-69): started, refused, or deferred into the start queue. The app and the CLI ask for
   * this; `command` answers the same bite with its text only.
   */
  async bite(
    this: Heart,
    projectSlug: string,
    arg?: string,
    actor: "user" | "head" = "user",
  ): Promise<BiteAnswer> {
    const holder: { answer: BiteAnswer | null } = { answer: null };
    const text = await this.systemEvents.command(
      { project: this.eventProject(projectSlug), actor, command: "bite" },
      async (refuse, about) => {
        const answer = await this.biteCard(this.projects.get(projectSlug), arg, refuse, about);
        holder.answer = answer;
        return answer.text;
      },
    );
    return holder.answer ?? { outcome: "refused", card: null, text, startsWhen: null, startsAt: null };
  }

  /**
   * Bite a card, or the next one: start it now, refuse it with what to do first (it is not a Ready card of the
   * project, a contract it consumes has no producer, a kill switch holds it), or defer it. A deferred card waits for
   * something that ends by itself (cards it depends on, its edit, an open breaker, a red main, files reserved for an
   * older card, a self-update's restart, the connection): it joins the persisted start queue, and the tick starts it
   * once it can, ahead of the eat's next pick, even after a restart (FIX-69).
   */
  async biteCard(
    this: Heart,
    project: Project,
    arg: string | undefined,
    refuse: Refuse,
    about: (card: string) => void,
  ): Promise<BiteAnswer> {
    const refused = (card: string | null, text: string): BiteAnswer => ({
      outcome: "refused",
      card,
      text: refuse(text),
      startsWhen: null,
      startsAt: null,
    });
    const cards = await this.cards(project);
    // With main red, its fix is the next card (FIX-110).
    const fix = cards.find((c) => c.status === "ready" && this.mainFixes(project.slug).includes(c.id));
    // The card may be named by its id, `#12`, `repo#12` or an old `AREA-N` id (boros#891); `#APP-1` still works.
    const exact = arg ? cards.find((c) => c.id === arg.replace(/^#/, "")) : undefined;
    const named: Resolution<Card> | null = exact
      ? { ok: true, card: exact }
      : arg
        ? this.cardByRef(project.slug, cards, arg)
        : null;
    if (named && !named.ok)
      return refused(
        null,
        arg && isAmbiguousCardRef(cards, arg)
          ? `${named.reason}, then bite it again.`
          : `${arg} is not a card of ${project.slug}. Check the id on the board or with rattle, then bite it again.`,
      );
    const target = named ? named.card : (fix ?? this.pick(cards, () => true));
    if (!target) {
      const safety = this.safetyHold(project.slug, false);
      if (safety) return refused(null, `No card can start: ${safety}.`);
      // Ready cards that only main's incident holds: say so rather than "no card is ready" (FIX-110).
      const heldBy = cards
        .filter((c) => c.status === "ready")
        .map((c) => this.mainHold(project.slug, c))
        .find((h) => h !== null);
      if (heldBy)
        return refused(
          null,
          heldBy.startsWith(MAIN_INFRA_HOLD)
            ? `No card can start yet: ${heldBy}. Cards start once main's CI passes.`
            : `No card can start yet: ${heldBy}. Follow the fix on the board, or eat ${project.slug}: the other cards start once main is green.`,
        );
      return refused(
        null,
        "No card is ready: they are all blocked, waiting on decisions or the board is empty. Rattle says why for each; retry a blocked card or answer the decisions, then bite again.",
      );
    }
    about(target.id);
    const id = target.id;
    if (target.status !== "ready")
      return refused(id, `${id} is ${target.status}, not ready. ${notReadyNext(id, target.status)}`);
    const unproduced = unproducedContracts(cards).get(id);
    if (unproduced)
      return refused(
        id,
        `${id} cannot start: ${unproducedReason(unproduced)}. Add a card that produces it, or remove it from what ${id} consumes, then bite it again.`,
      );
    // A kill switch holds the project's cards until the user releases it (HEART-36): nothing to wait for by itself.
    if (this.safety.killReason(project.slug)) {
      const safety = this.safetyHold(project.slug, false) ?? "a kill switch is engaged";
      return refused(
        id,
        `${id} cannot start: ${safety}. Release it with \`boros revive${this.safety.kill.global() ? "" : ` ${project.slug}`}\`, then bite it again.`,
      );
    }
    const deferred = (text: string, startsWhen: string | null, startsAt: Date | null = null): BiteAnswer => {
      this.biteQueue.defer({
        project: project.slug,
        card: id,
        source: arg ? "bite" : "pick",
        reason: text,
        startsWhen,
        startsAt: startsAt?.toISOString() ?? null,
        at: this.now().toISOString(),
      });
      return {
        outcome: "deferred",
        card: id,
        text: refuse(text),
        startsWhen,
        startsAt: startsAt?.toISOString() ?? null,
      };
    };
    // A card named by id waits for the same things as one the scheduler picks.
    const waits = blockers(target, new Map(cards.map((c) => [c.id, c])), frozenContracts(cards));
    // A long-term backlog card on its way is never started by boros (ADR 0109): biting those first or an eat would not
    // release it, so the answer and the queued reason name it, its lane and what the user does.
    const parked = longTermHolds(cards).find((h) => h.card === id);
    if (parked)
      return deferred(
        `${id} cannot start yet: ${longTermReason(parked)} ${id} starts once what it waits for (${waits.join(", ")}) is done.`,
        `once you promote ${parked.dependency} (promote_card) or move it to the near-term lane, and it is done`,
      );
    if (waits.length > 0)
      return deferred(
        `${id} cannot start yet: it waits for ${waits.join(", ")}. Bite those first, or eat ${project.slug}: it starts once they are done.`,
        `once ${waits.map((w) => w.replace(/ \(.*\)$/, "")).join(", ")} ${waits.length === 1 ? "is" : "are"} done`,
      );
    if (this.editing.has(`${project.slug}/${id}`))
      return deferred(`${id} is being edited: it starts once the edit is saved.`, "once its edit is saved");
    // An open circuit breaker holds the cards it concerns until its half-open try (HEART-36); the card-level hold
    // lets through the cards its scoped hold and its own fix card do not cover (FIX-249, FIX-265, FIX-266).
    const safety = this.safetyHoldCard(target, false, this.readyCached(project.slug));
    if (safety)
      return deferred(
        `${id} cannot start: ${safety}. It starts once the breaker lets cards through again (or close it: POST /api/safety/breakers/${project.slug}/close).`,
        "once the circuit breaker closes",
      );
    // Main is red: nothing but its fix starts (FIX-110).
    const held = this.mainHold(project.slug, target);
    if (held) {
      // An infrastructure hold has no fix card: the card starts once main's CI passes (boros#1449).
      if (held.startsWith(MAIN_INFRA_HOLD))
        return deferred(
          `${id} cannot start yet: ${held}. ${id} starts once main's CI passes.`,
          "once main's CI passes",
        );
      const next = fix ? `Bite ${fix.id} to fix main now` : "Follow the fix on the board";
      return deferred(
        `${id} cannot start yet: ${held}. ${next}: ${id} starts once main is green.`,
        "once main is green",
      );
    }
    // Files reserved for a card that waited longer are not taken by a bite either (FIX-99); a red main's fix takes
    // them anyway, since every card waits on it (FIX-110).
    const eligible = this.economy.eligible(project.slug);
    const reserved =
      arg && !this.mainFixes(project.slug).includes(id)
        ? this.reservedReason(cards, id, (c) => c.id === id || eligible(c))
        : null;
    if (reserved)
      return deferred(
        `${id} cannot start yet: ${reserved}. It starts by itself once they are free.`,
        "once the files reserved for an older card are free",
      );
    if (this.updater.holding()) {
      // The restart comes once the drain ends, at its deadline at the latest.
      const drain = this.updater.drain();
      return deferred(
        `${id} waits: ${this.updateStatus()} It starts by itself after the update restart.`,
        "after the update restart",
        drain ? new Date(drain.deadline) : null,
      );
    }
    // On a low battery a bite waits like an eat's cards: it starts once AC power returns (boros#1555).
    const battery = this.batteryHold();
    if (battery)
      return deferred(
        `${id} waits: ${battery}. It starts by itself then.`,
        "once AC power returns or the battery charges",
      );
    // Offline, new cards still start for `github.offlineStartHours` (boros#695); past it, none (FIX-77).
    const offline = this.connectivity.statusLine();
    if (offline && !this.connectivity.startsAllowed(this.d.settings.get().github.offlineStartHours))
      return deferred(
        `${id} waits: ${offline} It starts by itself once boros is back online.`,
        "once boros is back online",
      );
    // A card the user named keeps a budget pass through its automatic retries (boros#1351).
    if (arg) this.grantBudgetPass(project.slug, id);
    this.launch(project, target);
    return {
      outcome: "started",
      card: id,
      text: `Next: ${id} ${target.title} (${target.type}, ${target.version}).`,
      startsWhen: null,
      startsAt: null,
    };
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
      // Slots used against scheduler.maxAgents and the files holding the queue (HEART-161).
      ...this.queueStatusLines(project.slug, cards),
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
}
