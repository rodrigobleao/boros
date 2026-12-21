import type { Card, Project } from "@boros/shared";
import { IDLE_ANOMALY_MS, type IdleOutcome } from "../autopilot/anomaly";
import type { CardWait } from "../autopilot/stall";
import { type DetectorPass, lookbackMinutes, type TickInput } from "../detectors";
import type { Heart } from "../heart";
import { decideParallelism, type LoadSignals } from "../scheduler/parallel";
import { unproducedContracts } from "../scheduler/preflight";
import { planBatch, readyQueue } from "../scheduler/select";
import { quietNote } from "./card-changes";
import { HEART_CARD } from "./support";

/**
 * The autopilot's heart side (FIX-189): what the stall watch reads of a card and the supervision steps it takes on it,
 * and the 'nothing running' anomaly check of eating projects.
 */
export class HeartAutopilot {
  /**
   * The tick's one call to the detector registry (HEART-129): the stall watch, the 'nothing running' anomaly check and
   * the circuit breakers, then the system-level detectors over the event log's recent window. A raised signal is
   * logged once, whatever the ticks that see it again; a cleared one too.
   */
  detect(this: Heart, tick: Omit<TickInput, "now" | "events">): DetectorPass {
    const now = this.now();
    const events = this.eventWindow.read(now, lookbackMinutes(this.d.settings.get().detectors));
    const pass = this.detectors.run({ ...tick, now, events });
    for (const s of pass.raised)
      this.d.log?.warn(`signal ${s.detector}:${s.key} (${s.severity}): ${s.summary}`);
    for (const s of pass.cleared) this.d.log?.warn(`signal ${s.detector}:${s.key} is quiet again`);
    return pass;
  }

  /**
   * What a card shows of its progress: its status, the last message of any of its sessions, its place in the merge
   * queue and whether a run of this process holds it. A change in any of them is a progress event.
   */
  cardProgress(this: Heart, project: string, card: Card): string {
    const last = this.d.db.get<{ at: string | null }>(
      "SELECT MAX(m.at) AS at FROM sessions s JOIN messages m ON m.session_id = s.id WHERE s.project = ? AND s.card_id = ?",
      project,
      card.id,
    )?.at;
    const entry = this.queue.view(project).queue.find((e) => e.card === card.id);
    const running = this.running.has(`${project}/${card.id}`);
    return [card.status, last ?? "", entry?.state ?? "", running ? "running" : ""].join("|");
  }

  /** Why a card shows no progress without being stalled (see CardWait), or null. */
  cardWait(this: Heart, project: string, card: Card): CardWait | null {
    const key = `${project}/${card.id}`;
    if (this.connectivity.isOffline() || this.connectivity.isHeld(project, card.id)) return "network";
    if (this.wakeups.holding(project, card.id, this.now())) return "quota";
    const fang = this.runner.fangOf(project, card.id);
    if (fang && this.runner.question(fang)) return "user";
    if (this.runner.parkedCards().some((p) => p.project === project && p.card === card.id)) return "user";
    // A fang turn is under the HEART-66 watchdog; a card in the merge queue is the queue's (CI, a batch, main).
    if (this.runner.turnsRunning().includes(key)) return "owned";
    if (this.queue.view(project).queue.some((e) => e.card === card.id)) return "owned";
    return null;
  }

  /** Supervision step (a) on a stalled card: its head hears of it and the loop wakes. */
  stallNudge(this: Heart, project: Project, card: Card, reason: string): void {
    this.d.log?.warn(`stall watch: ${project.slug}/${card.id}: ${reason}`);
    // No event narrates a nudge or a resume that leaves the card's status as it is: these stay chat messages (boros#1600).
    this.noteForHead(project.slug, `${reason}. boros nudges it: the next step kills and resumes its run.`);
    this.queue.poke();
    this.wake();
  }

  /**
   * Supervision step (b): a run of this process is stopped (back to Ready, its work kept on its branch) and the card
   * resumes at the next tick, ahead of new cards, whatever its project's eat; a card no run holds resumes as it is.
   */
  stallKillAndResume(this: Heart, project: Project, card: Card, reason: string): void {
    const key = `${project.slug}/${card.id}`;
    if (this.running.has(key)) this.runner.abort(project.slug, card.id, `stalled: ${reason}`);
    this.rememberResume(key);
    this.noteForHead(project.slug, `${reason}. boros killed and resumed its run.`);
    this.wake();
  }

  /**
   * Supervision step (c): the card is blocked with cause `stalled` and no automatic retry, so the escalation ladder
   * (FIX-61) takes it from there. A run of this process that still holds it is stopped first, and the card is blocked
   * once that run ends.
   */
  stallEscalate(this: Heart, project: Project, card: Card, reason: string): void {
    const key = `${project.slug}/${card.id}`;
    const block = async () => {
      const current = this.cachedCard(project.slug, card.id) ?? card;
      if (current.status === "done" || current.status === "cancelled" || current.status === "blocked") return;
      this.recovery.record(project.slug, card.id, "stalled", reason, {
        kind: "digest",
        why: "the stall watch escalated it to the autopilot's ladder",
      });
      await this.setCardStatus(project, current, "blocked");
      await this.backend
        .comment(
          project,
          current,
          `### boros stopped this card\n\n${reason}, even after a nudge and a kill-and-resume. The autopilot's escalation ladder takes it from here (FIX-189).`,
        )
        .catch((e: unknown) => this.problem(e, `posting ${card.id}'s stall comment`));
      quietNote(this, project.slug, `${reason}: boros blocked it for the autopilot's ladder.`);
    };
    const run = this.running.get(key);
    if (run) {
      this.runner.abort(project.slug, card.id, `stalled: ${reason}`);
      void run.finally(() => block().catch((e: unknown) => this.problem(e, `blocking stalled ${card.id}`)));
      return;
    }
    void block().catch((e: unknown) => this.problem(e, `blocking stalled ${card.id}`));
  }

  /**
   * The 'nothing running' anomaly check (FIX-189), after the tick's starts: an eating project with Ready cards, quota
   * available and nothing running for two minutes starts a card, or files a bug when none can start and nothing
   * explains why. `quiet` (a self-update holding, offline, low disk) is a reason for nothing to start: no anomaly.
   * Its start respects the same ceiling as any tick start: scheduler.maxAgents across every project and the load
   * limits (CPU, memory, the merge queue) read from the tick's `signals`; no free slot is a stated reason to wait.
   */
  checkIdle(
    this: Heart,
    projects: Project[],
    cardsBy: Map<string, Card[]>,
    quiet: boolean,
    signals: LoadSignals,
  ): IdleOutcome[] {
    const outcomes: IdleOutcome[] = [];
    const limits = this.d.settings.get().scheduler;
    // Asked for one more agent, whatever the tick counted as startable: a miscount there is what this check catches.
    const noSlot = (): string | null => {
      const active = this.activeCount();
      const decision = decideParallelism(active, 1, signals, limits);
      if (decision.allowed > active) return null;
      return `no agent slot is free (${active} running of ${limits.maxAgents}${decision.limitedBy ? `; ${decision.limitedBy}` : ""})`;
    };
    const resuming = this.resumeList();
    const u = this.economy.snapshot();
    const quotaAvailable = [u.session, u.weekly].every((w) => w.usedPct === null || w.usedPct < 100);
    for (const project of projects) {
      const slug = project.slug;
      const cards = cardsBy.get(slug);
      const input = cards && !quiet ? this.schedulingInput(cards) : null;
      const ready = input ? readyQueue(input).filter((c) => !HEART_CARD.test(c.id)) : [];
      const outcome = this.autopilot.idle.observe(
        {
          project: slug,
          consuming: this.economy.eatState(slug).state === "eating",
          quotaAvailable,
          running: this.runningIn(slug).length + resuming.filter((k) => k.startsWith(`${slug}/`)).length,
          ready,
        },
        {
          start: () => {
            if (noSlot()) return null;
            const eligible = this.economy.eligible(slug);
            const card = this.pick(cards ?? [], eligible);
            if (!card) return null;
            this.launch(project, card);
            return this.running.has(`${slug}/${card.id}`) ? card : null;
          },
          why: (card) => noSlot() ?? this.idleHold(slug, cards ?? [], card),
        },
      );
      if (!outcome) continue;
      outcomes.push(outcome);
      this.idleOutcome(project, outcome);
    }
    return outcomes;
  }

  /** Why a Ready card legitimately waits, in words, or null when nothing the heart knows of holds it. */
  idleHold(this: Heart, slug: string, cards: Card[], card: Card): string | null {
    const hold = this.cardHold(slug, card);
    if (hold) return hold;
    if (unproducedContracts(cards).has(card.id)) return "it consumes a contract no open card produces";
    const plan = planBatch(
      this.schedulingInput(cards),
      this.d.settings.get().scheduler.maxAgents,
      () => true,
    );
    return plan.waiting.get(card.id) ?? null;
  }

  idleOutcome(this: Heart, project: Project, outcome: IdleOutcome): void {
    const minutes = IDLE_ANOMALY_MS / 60_000;
    if (outcome.outcome === "started") {
      const text = `${project.slug} had Ready cards, quota available and nothing running for ${minutes} minutes: the anomaly check started ${outcome.card}.`;
      this.d.log?.warn(text);
      // An anomaly, not a routine start: the card is only launched here and may still wait before its run begins
      // (its scope is refreshed first), so no narration is sure to follow. It stays a chat message (boros#1600).
      this.noteForHead(project.slug, text);
      return;
    }
    // Every Ready card waits for a stated reason: nothing is wrong.
    if (outcome.outcome === "explained") return;
    this.noteForHead(
      project.slug,
      `${project.slug} had Ready cards (${outcome.cards.join(", ")}), quota available and nothing running for ${minutes} minutes, and none could start: boros filed it as a bug.`,
    );
    // Without card ids, so the same anomaly is filed once, whichever cards it holds (problems are keyed by message).
    void this.reportProblem(
      new Error(
        `Ready cards, quota available and nothing running for ${minutes} minutes in an eating project, yet no card starts and nothing explains why`,
      ),
      `the idle anomaly check of ${project.slug}`,
    );
  }
}
