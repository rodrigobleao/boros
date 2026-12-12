import type { Card } from "@boros/shared";
import { LADDER_GRACE_MS } from "../autopilot/ladder";
import type { CardStop, WaitFacts, WaitingCase } from "../detectors";
import type { Heart } from "../heart";
import { readyQueue } from "../scheduler/select";
import { HEART_CARD } from "./support";

/** kv prefix of the waiting cases the heart acted on: each once, also across a restart. */
export const WAITING_ACTED = "waiting-on-human.acted.";

interface StopRow {
  card_id: string;
  cause: string;
  reason: string;
  stopped_at: string;
  due_at: string | null;
  note: string | null;
}

/** The head's brief for a project's waiting cases: what stopped, what boros does next, what it waits for. */
export function waitingBrief(project: string, cases: readonly WaitingCase[]): string {
  const lines = cases.map((c) => {
    const what = c.card
      ? `${c.card} (${c.state.replace("_", " ")})`
      : `${project} (Ready cards, nothing running)`;
    return [
      `- **${what}**, for ${c.minutes} minutes since ${c.since}${c.heartCause ? " — the heart is the cause: boros files a FIX card" : ""}`,
      `  - Stop reason: ${c.stopReason}`,
      `  - Recovery plan: ${c.plan}`,
      `  - Waits for: ${c.waitsFor}`,
    ].join("\n");
  });
  return [
    "Waiting on a human (HEART-155): these have waited for a person longer than boros allows, with no automatic retry, quota pause or update pending.",
    "",
    ...lines,
    "",
    "Act now with what you may do yourself (retry_card, update_card, split or cancel with a reason, promote_card, run_command bite) instead of leaving them to the user. Never eat, bask or resume: the eat state is the user's, and this automatic turn cannot change it. When only the user can answer (a one-way door's final step), say so once, plainly.",
  ].join("\n");
}

/** The 'waiting on a human' detector's heart side (HEART-155): the facts it reads and what the heart does about it. */
export class HeartWaitingOnHuman {
  /** What the detector reads of a project, in a few statements whatever its number of cards (FIX-120). */
  waitFacts(this: Heart, project: string, cards: Card[]): WaitFacts {
    const eat = this.d.db.get<{ state: string; reason: string | null }>(
      "SELECT state, reason FROM eats WHERE project = ?",
      project,
    );
    const stops = new Map<string, CardStop>();
    const retrying = new Set<string>();
    const blocked = new Set(cards.filter((c) => c.status === "blocked").map((c) => c.id));
    if (blocked.size > 0 || cards.some((c) => c.status === "ready"))
      for (const r of this.d.db.all<StopRow>(
        "SELECT card_id, cause, reason, stopped_at, due_at, note FROM card_recovery WHERE project = ?",
        project,
      )) {
        if (r.due_at !== null) {
          retrying.add(r.card_id);
          continue;
        }
        if (!blocked.has(r.card_id)) continue;
        const running = this.running.has(`${project}/${r.card_id}`);
        stops.set(r.card_id, {
          cause: r.cause,
          reason: r.reason,
          stoppedAt: r.stopped_at,
          note: r.note,
          ladderAt: running ? null : new Date(Date.parse(r.stopped_at) + LADDER_GRACE_MS).toISOString(),
        });
      }
    // A pending wake-up, due or not, is resumed by the tick itself.
    const quotaHeld = new Set(
      this.wakeups
        .pending()
        .filter((w) => w.project === project)
        .map((w) => w.card),
    );
    const resuming = this.resumeList().filter((k) => k.startsWith(`${project}/`)).length;
    // The eat state is the user's (FIX-232): only an eat they turned on, or one boros paused for quota, is watched.
    const state: WaitFacts["eat"] = this.economy.locked(project)
      ? "idle"
      : eat?.state === "eating"
        ? "eating"
        : eat?.state === "paused" && eat.reason === "usage"
          ? "quota"
          : eat?.state === "idle"
            ? "finished"
            : eat
              ? "paused"
              : "idle";
    const watched = state === "eating" || state === "quota";
    const ready = watched
      ? readyQueue(this.schedulingInput(cards)).filter((c) => !HEART_CARD.test(c.id))
      : [];
    const quotaHold =
      state !== "quota"
        ? null
        : !this.economy.quotaRoom()
          ? "the eat is paused for quota: it resumes by itself once the window has room"
          : !this.d.settings.get().feast.autoResume
            ? "the eat is paused for quota and feast.autoResume is off: the user resumes it"
            : null;
    return {
      eat: state,
      running: this.runningIn(project).length + resuming,
      retrying,
      quotaHeld,
      stops,
      ready,
      question: (card) => {
        const fang = this.runner.fangOf(project, card);
        return fang ? this.runner.question(fang) : null;
      },
      hold: (card) => quotaHold ?? this.idleHold(project, cards, card),
    };
  }

  /** Claim a waiting case: true the first time only, also across a restart. */
  claimWaiting(this: Heart, key: string): boolean {
    const k = `${WAITING_ACTED}${key}`;
    if (this.d.db.kvGet(k)) return false;
    this.d.db.kvSet(k, this.now().toISOString());
    return true;
  }

  /** Act on a project's new waiting cases, in the background: the tick never waits for the head. */
  actOnWaiting(this: Heart, project: string, cases: WaitingCase[]): void {
    void this.wakeForWaiting(project, cases).catch((e: unknown) =>
      this.problem(e, `acting on ${project}'s waiting cases`),
    );
  }

  /**
   * Wake the project's head with the cases (stop reason, recovery plan, what each waits for), file a FIX card for
   * each kind of case the heart itself causes, and list in the digest what the head did about them.
   */
  async wakeForWaiting(this: Heart, project: string, cases: WaitingCase[]): Promise<void> {
    const at = this.now().toISOString();
    const where = cases.map((c) => c.card ?? project).join(", ");
    this.d.log?.warn(`waiting on a human: ${project}: ${where}`);
    // One problem per kind, without card ids: the same cause is filed once, whichever cards it holds.
    for (const state of new Set(cases.filter((c) => c.heartCause).map((c) => c.state)))
      void this.reportProblem(new Error(HEART_CAUSE[state]), `the waiting-on-human detector of ${project}`);
    const brief = waitingBrief(project, cases);
    const id = this.borosHeadId(project);
    const known = id ? this.sessions.get(id) : undefined;
    let woke: string;
    if (id && known?.kind === "head" && !known.chat?.archivedAt) {
      const info = this.sessions.isLive(id) ? known : this.reviveChat(id);
      try {
        await this.headTurn(info, brief, "heart");
        woke = "boros woke the head";
      } catch (e) {
        this.noteForHead(project, brief);
        woke = `boros could not wake the head (${e instanceof Error ? e.message : String(e)}); the brief waits in its chat`;
      }
    } else {
      this.noteForHead(project, brief);
      woke = "no head chat is open: the brief waits in the project's chat";
    }
    const did = this.undoLog.list(project).filter((e) => e.at >= at);
    const actions =
      did.length > 0
        ? `The head did: ${did.map((e) => `${e.id} ${e.action} ${e.card} (${e.summary})`).join("; ")}.`
        : "The head took no card action.";
    this.digest.recordNote(project, {
      ref: `waiting-on-human:${cases[0]?.key ?? at}`,
      title: `Waiting on a human: ${where}`,
      detail: `${cases
        .map((c) => `${c.card ?? project}: ${c.stopReason}; plan: ${c.plan}; waits for ${c.waitsFor}.`)
        .join(" ")} ${woke}. ${actions}`,
    });
    this.hub.publish({ type: "digest.updated", project }, project);
  }
}

/** The problem filed when the heart is the cause, by kind of case. */
const HEART_CAUSE: Record<WaitingCase["state"], string> = {
  blocked:
    "A card stayed blocked past the waiting-on-human threshold with no recorded stop, so nothing can recover it",
  needs_decision:
    "A card stayed in needs_decision past the waiting-on-human threshold with no run waiting for its answer",
  idle: "An eating project kept Ready cards and nothing running past the waiting-on-human threshold, and nothing explains why",
};
