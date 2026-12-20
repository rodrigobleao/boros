import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import type { Heart } from "../heart";
import type { Promotion } from "../scheduler/promotion";
import { perHeart, registerHeartModule } from "./registry";

/**
 * Near-term backlog cards reach Ready by themselves (boros#1558, ADR 0110). The tick's promotions (ADR 0073) promote a
 * card that already has a write scope and criteria as it is; a near-term card that lacks them is **pulled**: boros
 * opens its card chat in autonomous mode, with a brief that checks it against main and the other cards (already done:
 * `close_card` with the commit; a duplicate: merged into the other card; stale: refreshed) and plans it. A card that
 * only needs planning is promoted by that session without a question; one with an open product or design decision
 * goes through the existing interview: the judge answers what is reversible as provisional decisions, and only an
 * irreducible decision waits for the user. A pull waiting for an answer, failed after its retries or kept is parked:
 * it holds no wave and no other card, and the digest lists it.
 */

/** kv key of a project's pulls. */
const PULLS = "backlog-pull.";

/** How many times a failed or refused planning is tried before the card is listed as failed with its reason. */
export const PULL_ATTEMPTS = 3;

/** How long a failed planning waits before its next try, times the attempts so far. */
export const PULL_RETRY_MS = 10 * 60_000;

/** A pull as stored: where it stands, and enough to tell its outcome once the card leaves the backlog. */
const Pull = z.object({
  /** open: its session works now; waiting: a question only the user answers; retry: due again at `dueAt`. */
  state: z.enum(["open", "waiting", "retry", "failed", "kept"]),
  attempts: z.number().int().min(0),
  sessionId: z.string().nullable(),
  /** Why it waits, failed or was kept. */
  reason: z.string().nullable(),
  dueAt: z.string().nullable(),
  /** Why boros pulls it: the Ready card that needs it, or its wave. */
  why: z.string(),
  /** Its session asked questions: an interview, not only a planning. */
  asked: z.boolean(),
  /** The card's text and plan when the pull failed or was kept: a change pulls it again. */
  fingerprint: z.string(),
  since: z.string(),
});
type Pull = z.infer<typeof Pull>;

const Pulls = z.record(z.string(), Pull);

/** Each heart's pulls in flight (their session's turn runs) and what it told the head once. */
const runsOf = perHeart(() => ({ flying: new Set<string>(), told: new Set<string>() }));

/** What a card's plan is made of: a change to any of it (by the user or a head) pulls a failed or kept card again. */
export function pullFingerprint(card: Card): string {
  return JSON.stringify([
    card.title,
    card.description,
    card.acceptance,
    card.writeScope,
    card.dependsOn,
    card.version,
  ]);
}

/** Whether boros must plan a near-term card before it can be promoted: it has no write scope or no criteria. */
export function needsPlanning(card: Pick<Card, "writeScope" | "acceptance">): boolean {
  return card.writeScope.length === 0 || card.acceptance.length === 0;
}

/** The pull's opening message: the card's interview (`lick`), with what boros checks before it plans it. */
export function pullBrief(card: Pick<Card, "id" | "title">, why: string): string {
  return [
    `lick ${card.id}: ${card.title}`,
    "",
    `boros pulls this near-term card toward Ready by itself (ADR 0110): ${why} Nobody reads this chat as it runs. Before you plan it:`,
    "1. If the default branch already meets the card, close it with `close_card` and the commit that holds the work.",
    '2. If it duplicates another card, merge it into that card: append what it adds there (`update_card` with `descriptionAppend`), then `cancel_card` this one ("duplicate of <card>").',
    "3. If its text, write scope or dependencies are stale against the code and the other cards, refresh them in what you promote.",
    "Then promote it with `promote_card` and the fields it needs. A card that only lacks a write scope, criteria or a split needs no question: plan it yourself. Ask a `boros-questions` block only for an open product or design decision: the judge answers what is reversible, and only an irreducible decision waits for the user, as one question with its options and your recommendation.",
  ].join("\n");
}

/** Near-term backlog cards boros plans, interviews and promotes by itself (boros#1558). */
export class HeartBacklogPull {
  /** A project's pulls, as stored. */
  pullsOf(this: Heart, slug: string): Record<string, Pull> {
    const raw = this.d.db.kvGet(`${PULLS}${slug}`);
    if (!raw) return {};
    try {
      const parsed = Pulls.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
      this.d.log?.warn(`${slug}: stored backlog pulls are malformed, forgotten: ${parsed.error.message}`);
    } catch (e) {
      this.d.log?.warn(
        `${slug}: stored backlog pulls are not JSON, forgotten: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return {};
  }

  /** Change one pull (null forgets it). */
  savePull(this: Heart, slug: string, cardId: string, pull: Pull | null): void {
    const pulls = this.pullsOf(slug);
    if (pull) pulls[cardId] = pull;
    else delete pulls[cardId];
    this.d.db.kvSet(`${PULLS}${slug}`, JSON.stringify(pulls));
    this.hub.publish({ type: "digest.updated", project: slug }, slug);
  }

  /** The near-term cards whose pull waits for the user, failed or was kept: they hold no wave and are not promoted. */
  parkedPulls(this: Heart, slug: string): Set<string> {
    return new Set(
      Object.entries(this.pullsOf(slug))
        .filter(([, p]) => p.state === "waiting" || p.state === "failed" || p.state === "kept")
        .map(([id]) => id),
    );
  }

  /** Whether a planning session of the project runs now: it keeps an eat, which would otherwise end with it. */
  pullsRunning(this: Heart, slug: string): boolean {
    return Object.values(this.pullsOf(slug)).some((p) => p.state === "open");
  }

  /** The digest's lines for pulls that wait for the user or failed after their retries. */
  pullsStuck(this: Heart, slug: string): Array<{ card: string; why: string }> {
    return Object.entries(this.pullsOf(slug)).flatMap(([card, p]) =>
      p.state === "waiting"
        ? [{ card, why: `near-term pull waits for your answer in its chat: ${p.reason ?? "a question"}` }]
        : p.state === "failed"
          ? [{ card, why: `boros could not plan this near-term card: ${p.reason ?? "no reason recorded"}` }]
          : [],
    );
  }

  /**
   * Why no planning session opens now, or null: boros is updating itself, or the session window is at or above
   * `feast.stopAtUsage`, so the quota running cards need is never spent on planning. An unknown reading holds nothing;
   * a window that resets lets the next tick open them again.
   */
  pullHeld(this: Heart): string | null {
    if (this.updater.holding()) return "boros is updating itself";
    const pct = this.usage.currentSessionPct(this.economy.runtime());
    const stop = this.d.settings.get().feast.stopAtUsage * 100;
    return pct !== null && pct >= stop
      ? `the session window is at ${Math.round(pct)}% (stop at ${Math.round(stop)}%)`
      : null;
  }

  /**
   * Each tick, before the promotions: settle what the pulls became. A card that left the backlog records its outcome; a
   * failed or kept card whose plan changed is pulled again; a session a restart cut, or one that resumed after a quota
   * pause and ended, is settled.
   */
  async followPulls(this: Heart, project: Project, cards: Card[]): Promise<void> {
    const runs = runsOf(this);
    const byId = new Map(cards.map((c) => [c.id, c]));
    for (const [id, pull] of Object.entries(this.pullsOf(project.slug))) {
      const card = byId.get(id) ?? this.cachedCard(project.slug, id);
      if (card?.status !== "backlog") {
        if (!runs.flying.has(`${project.slug}/${id}`))
          await this.pullOutcome(project, id, pull, card ?? null);
        continue;
      }
      if ((pull.state === "failed" || pull.state === "kept") && pullFingerprint(card) !== pull.fingerprint) {
        this.savePull(project.slug, id, null);
        continue;
      }
      if (
        pull.state === "open" &&
        !runs.flying.has(`${project.slug}/${id}`) &&
        !(pull.sessionId && (this.headPause(pull.sessionId) || this.unpausing.has(pull.sessionId)))
      )
        await this.settlePull(
          project,
          id,
          "its session ended before it promoted the card (a restart or a quota pause)",
        );
    }
  }

  /**
   * Pull a near-term card the tick would promote but cannot as it is: open its planning session in the background,
   * unless one is open, it waits its retry, it is parked, the user already talks about it, or the quota is held.
   * Whether a session was opened.
   */
  pullBacklogCard(this: Heart, project: Project, promotion: Promotion, why: string): boolean {
    const card = promotion.card;
    const slug = project.slug;
    const pull = this.pullsOf(slug)[card.id];
    if (pull && pull.state !== "retry") return false;
    if (pull?.dueAt && Date.parse(pull.dueAt) > this.now().getTime()) return false;
    // A chat about the card is open (the user's interview, lick all): that conversation plans it.
    if (this.sessions.chats.forCard(slug, card.id)) return false;
    if (this.pullHeld() !== null) return false;
    const open = Object.values(this.pullsOf(slug)).filter((p) => p.state === "open").length;
    if (open >= this.d.settings.get().interview.maxParallel.autonomous) return false;
    const key = `${slug}/${card.id}`;
    const runs = runsOf(this);
    if (runs.flying.has(key)) return false;
    runs.flying.add(key);
    this.savePull(slug, card.id, {
      state: "open",
      attempts: pull?.attempts ?? 0,
      sessionId: null,
      reason: null,
      dueAt: null,
      why,
      asked: false,
      fingerprint: pullFingerprint(card),
      since: this.now().toISOString(),
    });
    this.inBackground(
      this.runPull(project, card, why).finally(() => {
        runs.flying.delete(key);
        this.wake();
      }),
      `planning the near-term card ${card.id}`,
    );
    return true;
  }

  /** A pull's session: the card's chat in autonomous mode, its brief, then what it became. */
  async runPull(this: Heart, project: Project, card: Card, why: string): Promise<void> {
    let error: string | null = null;
    try {
      const { session, created } = await this.openCardChat(project.slug, card.id, undefined, "autonomous");
      if (!created) {
        // Someone opened the card's chat meanwhile: that conversation plans it.
        this.savePull(project.slug, card.id, null);
        return;
      }
      const pull = this.pullsOf(project.slug)[card.id];
      if (pull) this.savePull(project.slug, card.id, { ...pull, sessionId: session.id });
      await this.headTurn(session, pullBrief(card, why), "heart");
    } catch (e) {
      error = `its session failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    await this.settlePull(project, card.id, error);
  }

  /** The pull's session ended its turns: record what the card became, or count a failure. */
  async settlePull(this: Heart, project: Project, cardId: string, error: string | null): Promise<void> {
    const slug = project.slug;
    const pull = this.pullsOf(slug)[cardId];
    if (!pull) return;
    const fresh = await this.cards(project).catch(() => null);
    const card = fresh?.find((c) => c.id === cardId) ?? this.cachedCard(slug, cardId) ?? null;
    if (card?.status !== "backlog") return this.pullOutcome(project, cardId, pull, card);
    const now = this.pullsOf(slug)[cardId] ?? pull;
    // An answer only the user gives: the chat stays open, the card waits parked, and the digest lists it.
    if (now.state === "waiting") return;
    if (now.sessionId && this.headPause(now.sessionId)) return;
    if (this.digest.keptSince(slug, cardId, now.since)) {
      this.savePull(slug, cardId, {
        ...now,
        state: "kept",
        reason: "its interview kept it in the backlog",
        fingerprint: pullFingerprint(card),
      });
      return;
    }
    const reason = (error ?? this.pullLastWords(now.sessionId)).replace(/\s+/g, " ").slice(0, 300);
    const attempts = now.attempts + 1;
    this.closeInterview(slug, cardId);
    if (attempts < PULL_ATTEMPTS) {
      this.savePull(slug, cardId, {
        ...now,
        state: "retry",
        attempts,
        sessionId: null,
        reason,
        dueAt: new Date(this.now().getTime() + attempts * PULL_RETRY_MS).toISOString(),
      });
      this.d.log?.warn(`${slug}: planning ${cardId} failed (try ${attempts} of ${PULL_ATTEMPTS}): ${reason}`);
      return;
    }
    this.savePull(slug, cardId, {
      ...now,
      state: "failed",
      attempts,
      sessionId: null,
      reason,
      dueAt: null,
      fingerprint: pullFingerprint(card),
    });
    const told = `${slug}/failed/${cardId}`;
    const runs = runsOf(this);
    if (!runs.told.has(told)) {
      runs.told.add(told);
      const text = `boros could not plan the near-term card ${cardId} after ${attempts} tries: ${reason}. Plan it with promote_card, or change it so boros pulls it again.`;
      this.d.log?.warn(`${slug}: ${text}`);
      this.noteForHead(slug, text);
    }
  }

  /** Why a session ended without promoting the card: its last words, or that it said nothing. */
  pullLastWords(this: Heart, sessionId: string | null): string {
    const said = sessionId
      ? this.sessions.messages(sessionId).filter((m) => m.role === "assistant" || m.role === "system")
      : [];
    const last = said.at(-1)?.text.trim();
    return last
      ? `its session ended without promoting, closing or keeping the card: ${last}`
      : "its session ended without promoting, closing or keeping the card";
  }

  /** The card left the backlog: the digest says what its pull did, and the pull is forgotten. */
  async pullOutcome(
    this: Heart,
    project: Project,
    cardId: string,
    pull: Pull,
    card: Card | null,
  ): Promise<void> {
    const slug = project.slug;
    this.savePull(slug, cardId, null);
    if (!card) return;
    const outcome =
      card.status === "done"
        ? "closed as already done"
        : card.status === "cancelled"
          ? "merged into another card or cancelled"
          : pull.asked
            ? "interviewed and promoted"
            : "planned and promoted";
    const detail =
      card.status === "done"
        ? "main already met it: closed with the commit its issue names as evidence."
        : card.status === "cancelled"
          ? "its planning found it a duplicate or no longer wanted."
          : pull.asked
            ? `its interview settled an open decision (the judge's answers are provisional decisions you may swap), then promoted it. ${pull.why}`
            : `its planning gave it a write scope and criteria and promoted it, with no interview. ${pull.why}`;
    this.digest.recordNote(slug, {
      ref: `near-term-pull-${cardId}-${pull.since}`,
      title: `${cardId} ${card.title}: ${outcome}`,
      detail,
    });
    this.hub.publish({ type: "digest.updated", project: slug }, slug);
    if (card.status === "ready")
      await this.backend
        .comment(project, card, `### Why boros promoted this card\n\n${pull.why}`)
        .catch((e) => this.problem(e, `commenting on ${cardId}'s promotion`));
  }

  /**
   * An autonomous chat's questions went to the judge (heart/interviews.ts answerForUser): a pull's session became an
   * interview, and `waiting` (when given) is what only the user answers: the card waits for them, parked.
   */
  pullAsked(this: Heart, slug: string, sessionId: string, waiting: string | null): void {
    const entry = Object.entries(this.pullsOf(slug)).find(([, p]) => p.sessionId === sessionId);
    if (!entry) return;
    const [cardId, pull] = entry;
    this.savePull(
      slug,
      cardId,
      waiting ? { ...pull, asked: true, state: "waiting", reason: waiting } : { ...pull, asked: true },
    );
  }
}

declare module "./registry" {
  interface HeartMethods extends HeartBacklogPull {}
}

registerHeartModule(HeartBacklogPull);
