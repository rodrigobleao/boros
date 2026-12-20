import { type Card, QueueEntryView } from "@boros/shared";
import { z } from "zod";
import { isHeartCard } from "../heart/support";
import { decideParallelism, type ParallelDecision } from "../scheduler/parallel";
import { unproducedContracts, unproducedReason } from "../scheduler/preflight";
import { type LongTermHold, longTermHolds, longTermReason } from "../scheduler/promotion";
import { queuePictureLines } from "../scheduler/queue-holders";
import {
  CONSTITUTION_FILE,
  cardStep,
  effectiveRisk,
  irreversibleKind,
  irreversibleReason,
} from "../scheduler/risk";
import { blockers, planBatch, readyQueue } from "../scheduler/select";
import {
  holdLine,
  holdReportKey,
  idleMinutesKey,
  idleMinutesText,
  readHoldReport,
  readIdleMinutes,
} from "../scheduler/waits";
import { limiterOf, startLimiterLines } from "../sessions/start-limiter";
import { projectsOf } from "./scope";
import { defineTool, type InspectorContext, type ReadDb } from "./types";

const project = z
  .string()
  .max(80)
  .optional()
  .describe("The project's slug; a project's own session may leave it out.");

/** Cards the heart runs itself, never a fang: the scheduler leaves them out of its picks. */

/**
 * What the scheduler last reported of a project's holds, each with its remedy (boros#1424), and the day's idle
 * minutes by hold cause, from the kv table.
 */
export function holdLines(ctx: Pick<InspectorContext, "db">, slug: string): string[] {
  const lines: string[] = [];
  const report = readHoldReport(ctx.db.kvGet(holdReportKey(slug)));
  if (report && report.holds.length > 0) {
    lines.push(`Holds as of ${report.at}, each with its remedy:`);
    for (const h of report.holds) lines.push(`- ${holdLine(h)}`);
  }
  const idle = readIdleMinutes(ctx.db.kvGet(idleMinutesKey(slug)));
  const text = idle ? idleMinutesText(idle) : null;
  if (text) lines.push(`${text}.`);
  return lines;
}

/** The projects with cards or eat records in the session's reach, sorted. */
function reachable(ctx: InspectorContext, asked: string | undefined): string[] | string {
  const reach = projectsOf(ctx, asked);
  if (typeof reach === "string") return reach;
  if (reach.project !== null) return [reach.project];
  const slugs = new Set([
    ...ctx.cards.list(null).map((c) => c.card.project),
    ...ctx.db.all<{ project: string }>("SELECT project FROM eats").map((r) => r.project),
  ]);
  return [...slugs].sort();
}

interface Eat {
  state: "eating" | "paused" | "idle";
  reason: string | null;
}

function eatOf(ctx: InspectorContext, slug: string): Eat {
  return (
    ctx.db.get<Eat>("SELECT state, reason FROM eats WHERE project = ?", slug) ?? {
      state: "idle",
      reason: null,
    }
  );
}

/** Why the eat state keeps a card of this risk from starting, or null. */
function eatReason(ctx: InspectorContext, slug: string, card: Card): string | null {
  if (ctx.scheduling.allows(slug, card)) return null;
  const eat = eatOf(ctx, slug);
  if (eat.state === "paused") return `eat paused${eat.reason ? `: ${eat.reason}` : ""}`;
  if (ctx.settings().feast.eatLocked.includes(slug)) return "the project is eat-locked (feast.eatLocked)";
  const sc = ctx.settings().selfConsumption;
  const risk = effectiveRisk(card, slug, ctx.settings());
  return sc.mode === "on"
    ? `eat is off, and self-consumption does not take ${risk}-risk cards`
    : "eat is off (nothing is eating this project, and self-consumption is off)";
}

/** The long-term backlog card behind an unmet dependency, as a sentence after it; empty without one. */
function longTermWhy(hold: LongTermHold | undefined): string {
  return hold ? `. ${longTermReason(hold)}` : "";
}

interface Verdict {
  card: Card;
  /** Null: nothing holds the card but, maybe, a free slot. */
  why: string | null;
}

/**
 * A project's Ready cards in the scheduler's order, each with what keeps it from starting, and the ids it would
 * start now, in the order it takes them.
 */
function verdicts(
  ctx: InspectorContext,
  slug: string,
  cards: Card[],
): { verdicts: Verdict[]; picks: string[] } {
  const input = ctx.scheduling.input(cards);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const unproduced = unproducedContracts(cards);
  const ordered = readyQueue(input);
  const queued = new Set(ordered.map((c) => c.id));
  const gate = (c: Card): string | null => {
    if (isHeartCard(c)) return "the heart runs it itself; the scheduler never picks it";
    const missing = unproduced.get(c.id);
    if (missing) return `unproduced contract: ${unproducedReason(missing)}`;
    return ctx.scheduling.hold(slug, c) ?? eatReason(ctx, slug, c);
  };
  const plan = planBatch(input, Number.MAX_SAFE_INTEGER, (c) => gate(c) === null);
  const out: Verdict[] = ordered.map((card) => {
    const held = gate(card);
    if (held) return { card, why: held };
    const overlap = plan.waiting.get(card.id);
    return { card, why: overlap ? `scope overlap: ${overlap}` : null };
  });
  // Ready by status, yet held by what it waits for: the scheduler's queue leaves these out. One a long-term backlog
  // card holds says so: no card finishing ends that wait, only the user (ADR 0109).
  const parked = new Map(longTermHolds(cards).map((h) => [h.card, h]));
  for (const card of cards.filter((c) => c.status === "ready" && !queued.has(c.id)))
    out.push({
      card,
      why: `unmet dependency: ${blockers(card, byId, input.frozenContracts).join(", ")}${longTermWhy(parked.get(card.id))}`,
    });
  return { verdicts: out, picks: plan.picked.map((c) => c.id) };
}

/**
 * The parallelism decision the next tick takes, over every project's cards that could start (whatever the session's
 * reach: the limit is the machine's, and only counts leave here).
 */
export function parallelismNow(ctx: InspectorContext): {
  active: number;
  resuming: number;
  startable: number;
  decision: ParallelDecision;
} {
  const slugs = reachable({ ...ctx, project: null }, undefined);
  const all = typeof slugs === "string" ? [] : slugs;
  const startable = all.reduce(
    (n, slug) =>
      n +
      verdicts(
        ctx,
        slug,
        ctx.cards.list(slug).map((c) => c.card),
      ).picks.length,
    0,
  );
  const { active, resuming, signals } = ctx.scheduling.load();
  return {
    active,
    resuming,
    startable,
    decision: decideParallelism(active, startable + resuming, signals, ctx.settings().scheduler),
  };
}

const inspectScheduler = defineTool({
  name: "inspect_scheduler",
  description:
    "Show what the scheduler sees now: each project's Ready cards in the order it picks them, which start at the next tick, the agent slots each project uses against scheduler.maxAgents, the files holding the queue with the cards waiting and the holder of each, the session start limiter (starts in the last minute, sessions working, and the sessions waiting to start in order), each hold with its remedy (what ends it and when, and whether it degraded to one slot because nothing is fixing it), the day's idle minutes by hold cause, and for each card that does not start, why (unmet dependency, unproduced contract, scope overlap with a named card, parallelism limit, quota, eat paused or off, or another hold of the heart).",
  input: { project },
  run(ctx, input) {
    const slugs = reachable(ctx, input.project);
    if (typeof slugs === "string") return slugs;
    const s = ctx.settings().scheduler;
    const { active, resuming, signals } = ctx.scheduling.load();
    const perProject = slugs.map((slug) => {
      const cards = ctx.cards.list(slug).map((c) => c.card);
      const picture = ctx.scheduling.queue?.(slug, cards);
      return { slug, ...verdicts(ctx, slug, cards), queue: picture ? queuePictureLines(picture) : [] };
    });
    const startable = perProject.reduce((n, p) => n + p.picks.length, 0);
    const decision = decideParallelism(active, startable + resuming, signals, s);
    let free = Math.max(0, decision.allowed - active);
    const limit = decision.limitedBy ?? `scheduler.maxAgents (${s.maxAgents})`;
    const lines = [
      `Running: ${active} card(s); the scheduler allows ${decision.allowed} in all${decision.limitedBy ? ` (limited by ${decision.limitedBy})` : ""}.`,
    ];
    for (const p of perProject) {
      lines.push(`Project ${p.slug}: ${p.verdicts.length} Ready card(s), in pick order.`);
      lines.push(...p.queue);
      lines.push(...holdLines(ctx, p.slug));
      const starting = new Set<string>();
      for (const id of p.picks) {
        if (free === 0) break;
        starting.add(id);
        free--;
      }
      p.verdicts.forEach((v, i) => {
        const why = v.why ?? (starting.has(v.card.id) ? null : `parallelism limit: ${limit}`);
        lines.push(
          `${i + 1}. ${p.slug}/${v.card.id} ${v.card.title} — ${why === null ? "starts at the next tick" : `waits: ${why}`}`,
        );
      });
    }
    // Every agent session, not only cards' fangs, waits its turn in the start limiter (HEART-167).
    const limiter = limiterOf(ctx.sessions);
    if (limiter) {
      // Counts are the machine's; the waiting sessions shown are those in the session's reach.
      const reach = projectsOf(ctx, input.project);
      const own = typeof reach === "string" ? null : reach.project;
      lines.push(...startLimiterLines(limiter.view(), ctx.now(), (q) => own === null || q.project === own));
    }
    return lines.join("\n");
  },
});

const interviewAge = (ctx: InspectorContext, since: string): string => {
  const ms = ctx.now().getTime() - Date.parse(since);
  if (!Number.isFinite(ms) || ms < 0) return "unknown";
  const min = Math.floor(ms / 60_000);
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60}m`;
};

const inspectInterviews = defineTool({
  name: "inspect_interviews",
  description:
    "Show the interview queue (lick all) of each project: its entries with card, state and age, the slots in use and by which session, the queue's limit and what holds it, and interviews paused for quota.",
  input: { project },
  run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const slugs = ctx.interviews.projects().filter((p) => reach.project === null || p === reach.project);
    if (slugs.length === 0) return "No interview queue is running.";
    const paused = ctx.interviews.pausedByQuota();
    const lines: string[] = [];
    for (const slug of slugs.sort()) {
      const view = ctx.interviews.view(slug);
      if (!view) continue;
      const open = view.entries.filter((e) => e.state === "open");
      lines.push(
        `Project ${slug}: lane ${view.lane}, ${view.mode} mode, queue ${view.state}, since ${view.startedAt}. Slots ${open.length}/${view.maxParallel} in use${view.held ? `; no new interview opens: ${view.held}` : ""}.`,
      );
      for (const e of view.entries) {
        const session = e.sessionId ? ctx.sessions.get(e.sessionId) : null;
        const age = interviewAge(ctx, session?.startedAt ?? view.startedAt);
        const p = paused.find((x) => x.project === slug && x.card === e.card);
        lines.push(
          `- ${e.card} [${e.state}] age=${age}${session ? "" : " (queue's)"}${e.sessionId ? ` session=${e.sessionId}` : ""}${e.skips > 0 ? ` skips=${e.skips}` : ""}${p ? ` paused for ${p.runtime} ${p.window} quota until ${p.retryAt}` : ""} — ${e.title}`,
        );
      }
      for (const g of ctx.interviews.gaveUp(slug)) lines.push(`- ${g.card} gave up: ${g.why}`);
    }
    lines.push(
      `Interviews waiting for the user's answer, in every project: ${ctx.interviews.waitingCount()}.`,
    );
    return lines.join("\n");
  },
});

/** Where the merge queue keeps its entries (queue/store.ts), read here without the store's write access. */
const QUEUE_ENTRIES = "queue:entries";

/**
 * The reasons the runner recorded for the approvals it asked for (`project/card` -> reason), from the merge queue's
 * entries: the step it read from the branch's real changes (CardRunner.waitForApproval). An unreadable record gives
 * none, and the tool then says the reason is not recorded.
 */
export function recordedApprovals(db: Pick<ReadDb, "kvGet">): Map<string, string> {
  const out = new Map<string, string>();
  let stored: unknown;
  try {
    stored = JSON.parse(db.kvGet(QUEUE_ENTRIES) || "[]");
  } catch {
    return out;
  }
  const entries = z.array(QueueEntryView).safeParse(stored);
  if (!entries.success) return out;
  for (const e of entries.data)
    if (e.state === "approval")
      out.set(`${e.project}/${e.card}`, (e.note ?? "").replace(/^waits for you because /, ""));
  return out;
}

/**
 * Whether a card's merge waits for the user (boros#156). The runner decides from the files the branch really changed
 * (CardRunner.irreversibleStep), which the inspector does not read. So an approval the runner asked for is reported
 * with the reason it `recorded` in the merge queue, never one inferred here: the card's words may name one step
 * (publishing) while its branch takes another that comes first (the Constitution). Before the runner decides, a card
 * whose own words name an irreversible step needs the approval; a write scope that merely allows the Constitution
 * (`brain/**`) only may, and is said so instead of predicted as needed.
 */
export function approvalForecast(card: Card, recorded?: string): { approval: string; reason: string } {
  const said = irreversibleKind(cardStep(card, []));
  if (recorded !== undefined || card.status === "awaiting_approval") {
    const reason = recorded
      ? ` because ${recorded}`
      : ` (the merge queue holds no reason for it${said ? `; by its own words, ${irreversibleReason(said)}` : ""})`;
    return { approval: "needed, waiting for the user", reason };
  }
  if (said) return { approval: "needed", reason: ` because ${irreversibleReason(said)}` };
  if (irreversibleKind(cardStep(card)) === "constitution")
    return {
      approval: "not needed",
      reason: ` unless its branch changes the Constitution (${CONSTITUTION_FILE}), which its write scope allows`,
    };
  return { approval: "not needed", reason: "" };
}

const inspectMergeQueue = defineTool({
  name: "inspect_merge_queue",
  description:
    "List the cards in review or awaiting approval in merge order (oldest first), with their pull request, whether CI passed and whether the user's approval is needed.",
  input: { project },
  async run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const enqueued = new Map(
      ctx.db
        .all<{ project: string; card_id: string; enqueued_at: string }>(
          "SELECT project, card_id, enqueued_at FROM merge_queue",
        )
        .map((r) => [`${r.project}/${r.card_id}`, r.enqueued_at]),
    );
    const waiting = ctx.cards
      .list(reach.project)
      .filter(({ card }) => card.status === "review" || card.status === "awaiting_approval")
      .map((c) => ({ ...c, since: enqueued.get(`${c.card.project}/${c.card.id}`) ?? c.updatedAt }))
      .sort((a, b) => a.since.localeCompare(b.since));
    if (waiting.length === 0) return "No card is in review or awaiting approval.";
    const asked = recordedApprovals(ctx.db);
    const out = [`${waiting.length} card(s) in merge order:`];
    for (const [i, w] of waiting.entries()) {
      const { card, since } = w;
      const key = `${card.project}/${card.id}`;
      const branch = ctx.db.kvGet(`branch:${key}`) || null;
      let pr = "no pull request recorded";
      try {
        const parsed = JSON.parse(ctx.db.kvGet(`pr:${key}`) || "null") as { number?: number } | null;
        if (parsed?.number) pr = `PR #${parsed.number}`;
      } catch {
        pr = "unreadable pull request record";
      }
      let checks = "unknown";
      if (ctx.checks && branch) {
        try {
          checks = await ctx.checks(card.project, card, branch);
        } catch (e) {
          checks = `unreadable (${e instanceof Error ? e.message : String(e)})`;
        }
      }
      const { approval, reason } = approvalForecast(card, asked.get(key));
      out.push(
        `${i + 1}. ${key} [${card.status}] since ${since} ${pr} checks=${checks} approval=${approval}${reason} — ${card.title}`,
      );
    }
    return out.join("\n");
  },
});

const inspectEat = defineTool({
  name: "inspect_eat",
  description:
    "Show for each project whether eat is on, paused or off and why, and whether self-consumption is on (and which risks it takes).",
  input: { project },
  run(ctx, input) {
    const slugs = reachable(ctx, input.project);
    if (typeof slugs === "string") return slugs;
    const sc = ctx.settings().selfConsumption;
    const on = sc.mode === "on";
    const lines = [
      `Self-consumption: ${sc.mode}${on ? ` (eligible risks: ${sc.eligibleRisks.join(", ") || "none"})` : ""}.`,
    ];
    for (const slug of slugs) {
      const eat = eatOf(ctx, slug);
      const why =
        eat.reason ??
        (eat.state === "idle"
          ? on
            ? "not eating; self-consumption still starts eligible cards"
            : "nothing asked it to eat"
          : eat.state === "eating"
            ? "eating until the backlog is done or quota stops it"
            : "no reason recorded");
      lines.push(`${slug}: ${eat.state === "idle" ? "off" : eat.state} — ${why}`);
    }
    return lines.join("\n");
  },
});

export const queueTools = [inspectScheduler, inspectInterviews, inspectMergeQueue, inspectEat];
