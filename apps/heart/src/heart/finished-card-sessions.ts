import type { Heart } from "../heart";
import { registerHeartModule } from "./registry";

/** Name of the event consumer that ends the sessions of a card that became done or cancelled (boros#1709). */
export const FINISHED_CARD_CONSUMER = "finished-card-sessions";

/** The kv key holding when the consumer began on this heart's database: earlier status changes end nothing. */
export const FINISHED_CARD_SINCE = "finished-card-sessions.since";

/** The session kinds that belong to a card's work; chats are archived with their card, not ended. */
const CARD_WORK = ["fang", "chew", "rescue", "research", "judge"];

/**
 * A done or cancelled card has no work left, so no session of it may stay open: the sidebar and the board must tell
 * the same story. Two things end them: a consumer of `card.status_changed` (ADR 0072), which sees every status change
 * whichever path made it (a merge, a rescue, an adoption, an already-satisfied card, a reconcile, a card resumed from
 * a restart), and a sweep at boot and on every tick for the sessions of a card that finished while no consumer ran.
 */
export class HeartFinishedCardSessions {
  /** End every open session of one card; returns how many it ended. */
  endCardSessions(this: Heart, project: string, card: string): number {
    const rows = this.d.db.all<{ id: string }>(
      `SELECT id FROM sessions WHERE project = ? AND card_id = ? AND state != 'ended'
         AND kind IN (${CARD_WORK.map(() => "?").join(", ")})`,
      project,
      card,
      ...CARD_WORK,
    );
    for (const { id } of rows) this.sessions.close(id);
    return rows.length;
  }

  /** End the open sessions of every card already done or cancelled; returns how many it ended. */
  endFinishedCardSessions(this: Heart): number {
    const open = this.d.db.all<{ project: string; card_id: string }>(
      `SELECT DISTINCT project, card_id FROM sessions WHERE state != 'ended' AND project IS NOT NULL
         AND card_id IS NOT NULL AND kind IN (${CARD_WORK.map(() => "?").join(", ")})`,
      ...CARD_WORK,
    );
    let ended = 0;
    for (const { project, card_id } of open) {
      const status = this.cachedCard(project, card_id)?.status;
      if (status === "done" || status === "cancelled") ended += this.endCardSessions(project, card_id);
    }
    return ended;
  }
}

declare module "./registry" {
  interface HeartMethods extends HeartFinishedCardSessions {}
}

registerHeartModule(HeartFinishedCardSessions, {
  init: (heart) => {
    // The consumer reads every retained event on its first run: only changes from now on end sessions.
    if (heart.d.db.kvGet(FINISHED_CARD_SINCE) === null)
      heart.d.db.kvSet(FINISHED_CARD_SINCE, heart.now().toISOString());
    heart.eventConsumers.register(FINISHED_CARD_CONSUMER, (event) => {
      if (event.kind !== "card.status_changed" || event.card === null) return;
      if (event.data.to !== "done" && event.data.to !== "cancelled") return;
      const since = heart.d.db.kvGet(FINISHED_CARD_SINCE);
      if (since !== null && event.at < since) return;
      // A late or replayed delivery: a card reopened since (cancelled, then ready again) keeps its live sessions.
      const status = heart.cachedCard(event.project, event.card)?.status;
      if (status !== "done" && status !== "cancelled") return;
      heart.endCardSessions(event.project, event.card);
    });
  },
});
