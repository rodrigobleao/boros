import { BOROS_SLUG, type Card } from "@boros/shared";
import { z } from "zod";
import type { SloId, SloReport, SloResult } from "../slo/slo";
import { type HoldRemedy, holdText } from "./waits";

/**
 * The error budget policy (boros#1199): while any of boros's SLOs (apps/heart/src/slo) is burned, the boros project's
 * Ready cards put fix cards first and feature cards yield to fixes (boros#1399): a feature waits while a startable fix,
 * perf or chore card takes the slot, and with none, at most `featureSlots` features run at once, so boros never idles
 * on a burned budget. An SLO holds only while it is burned over its long window and still burning over its short one
 * (boros#1375): one that is under target again over the short window is recovering, and holds nothing. Other projects
 * are untouched: the SLOs measure boros itself. HEART-36's kill switch and circuit breakers stay separate.
 */
export interface BudgetPolicy {
  /** The SLOs holding the policy, in their report order; never empty. */
  burned: readonly SloId[];
  /** Which windows hold each of them, and since when (boros#1375); absent for a policy built by hand. */
  burns?: readonly BudgetBurn[];
  /** Only the target of a named bite or a restart recovery, for this scheduling pass. */
  requestedCard?: string;
  /**
   * Cards holding a budget pass (boros#1351): started by a named bite, they keep it through their own automatic
   * retries, until a stop waits for a human or they finish.
   */
  passes?: ReadonlySet<string>;
  /**
   * Feature cards that may run at once while the budget burns (slo.burnFeatureSlots, boros#1399); absent: 1. Features
   * holding a pass or asked for by name neither count nor wait for it.
   */
  featureSlots?: number;
  /**
   * What ends the burn (boros#1424): fix cards merging; in flight while a fix card of the project runs or can start.
   * Absent for a policy built by hand: its reasons name no remedy.
   */
  remedy?: HoldRemedy;
}

/** slo.burnFeatureSlots's default: one feature at a time while the error budget burns (boros#1399). */
export const BURN_FEATURE_SLOTS = 1;

/** One SLO holding the policy: burned over its `days`-day window and burning over its `hours`-hour one since `since`. */
export interface BudgetBurn {
  id: SloId;
  days: number;
  /** The short window, when the report measured one. */
  hours?: number;
  since?: string;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Whether an SLO holds the policy now: burned over its long window, and burning over its short one (boros#1375). A
 * result without a short window (an older report) holds while burned, as before.
 */
export function sloHolds(slo: SloResult): boolean {
  return slo.burned && (slo.short?.burning ?? true);
}

/** An SLO burned over its long window that is under target over its short one: it holds nothing (boros#1375). */
export function sloRecovering(slo: SloResult): boolean {
  return slo.burned && slo.short?.burning === false;
}

function burnOf(slo: SloResult): BudgetBurn {
  const days = Math.round((Date.parse(slo.window.to) - Date.parse(slo.window.from)) / DAY_MS);
  return {
    id: slo.id,
    days,
    ...(slo.short ? { hours: slo.short.hours } : {}),
    ...(slo.short?.since ? { since: slo.short.since } : {}),
  };
}

/**
 * The policy in force for a project's cards under the SLO report, or undefined when none is: no SLO burned over its
 * long window, or every burned one recovering over its short window (boros#1375).
 */
export function budgetPolicy(project: string, report: SloReport | null): BudgetPolicy | undefined {
  if (project !== BOROS_SLUG || !report?.burned) return undefined;
  const holding = report.slos.filter(sloHolds);
  return holding.length > 0 ? { burned: holding.map((s) => s.id), burns: holding.map(burnOf) } : undefined;
}

/** Which windows hold one SLO, and since when: `ready: burned over 7 days, burning over the last 24 h since …`. */
export function burnText(burn: BudgetBurn): string {
  const long = `${burn.id}: burned over ${burn.days} days`;
  if (burn.hours === undefined) return long;
  return `${long}, burning over the last ${burn.hours} h${burn.since ? ` since ${burn.since}` : ""}`;
}

/**
 * A card's place under the policy: a fix (0) goes before the other non-feature types (1), and those before features
 * (2), which yield to them (boros#1399); without a policy, all are equal.
 */
export function budgetFirst(card: Card, policy: BudgetPolicy | undefined): number {
  if (!policy || card.type === "fix") return 0;
  return card.type === "feat" ? 2 : 1;
}

/**
 * Whether the policy gates this card: a feature card, unless a bite or a restart asked for it now or it holds a budget
 * pass (boros#1351). A gated feature yields to startable non-feature cards and runs within `featureSlots`.
 */
export function budgetGated(card: Card, policy: BudgetPolicy | undefined): boolean {
  return (
    policy !== undefined &&
    card.type === "feat" &&
    policy.requestedCard !== card.id &&
    !policy.passes?.has(card.id)
  );
}

/** Features that may run at once under the policy (slo.burnFeatureSlots). */
export function featureSlots(policy: BudgetPolicy): number {
  return policy.featureSlots ?? BURN_FEATURE_SLOTS;
}

/** Why a gated feature waits for the startable non-feature card that takes the slot (boros#1399). */
export function budgetYieldReason(policy: BudgetPolicy): string {
  const slos = policy.burns ? policy.burns.map(burnText).join("; ") : policy.burned.join(", ");
  return `error budget burned (SLO ${slos}): features yield to fixes`;
}

/** Why a gated feature waits for a running feature to end: the limit of slo.burnFeatureSlots holds it (boros#1399). */
export function budgetLimitReason(policy: BudgetPolicy): string {
  const n = featureSlots(policy);
  return `${n === 1 ? "one feature" : `${n} features`} at a time while the error budget burns`;
}

/**
 * The error budget's hold over a feature, as the scheduler reports it with its remedy (boros#1424): `why` is the plan's
 * reason (budgetYieldReason or budgetLimitReason), which Heart.cardHold says as it is. Null for a policy without one.
 */
export function budgetHold(
  policy: BudgetPolicy,
  why: string,
): { reason: string; remedy: HoldRemedy; text: string } | null {
  return policy.remedy ? { reason: why, remedy: policy.remedy, text: holdText(why, policy.remedy) } : null;
}

/**
 * What features did under one burn of the error budget (boros#1399), kept in the kv table under budgetYieldKey: the
 * features that yielded their slot to a non-feature card, and those that ran under slo.burnFeatureSlots, since the
 * burn was first seen.
 */
export const BudgetYield = z.object({
  since: z.string(),
  yielded: z.array(z.string()),
  ran: z.array(z.string()),
});
export type BudgetYield = z.infer<typeof BudgetYield>;

/** The kv key of a project's BudgetYield. */
export function budgetYieldKey(project: string): string {
  return `budget-yield:${project}`;
}

/** A stored BudgetYield; an unreadable value reads as none (it only counts, it holds nothing). */
export function readBudgetYield(raw: string | null): BudgetYield | null {
  if (!raw) return null;
  try {
    const parsed = BudgetYield.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Not JSON: the heart wrote it, so this never happens; the counts start again.
    return null;
  }
}

/**
 * A scheduling round's features added to the burn's record: each feature counts once per burn, as yielded and as run.
 * Null when the round changes nothing.
 */
export function addBudgetYield(
  prev: BudgetYield | null,
  now: string,
  round: { yielded: Iterable<string>; ran: Iterable<string> },
): BudgetYield | null {
  const record = prev ?? { since: now, yielded: [], ran: [] };
  const yielded = [...new Set([...record.yielded, ...round.yielded])];
  const ran = [...new Set([...record.ran, ...round.ran])];
  if (prev && yielded.length === prev.yielded.length && ran.length === prev.ran.length) return null;
  return { since: record.since, yielded, ran };
}

/** The counts as one line, shared by the digest and inspect_scheduler. */
export function budgetYieldText(y: BudgetYield, limit: number): string {
  return `${y.yielded.length} feature(s) yielded to fixes, ${y.ran.length} ran under the limit of ${limit} (slo.burnFeatureSlots) since ${y.since}`;
}

export interface ErrorBudgetDeps {
  /** Computes the SLO report now (reads the event log, the tables and the release tags). */
  report: () => Promise<SloReport>;
  now: () => Date;
  /** How long a report stays current before the next read refreshes it. */
  refreshMs?: number;
  warn?: (line: string) => void;
}

/** Five minutes: the SLOs span days, so a fresher report changes nothing the scheduler would notice. */
export const BUDGET_REFRESH_MS = 5 * 60_000;

/**
 * The heart's current SLO report for the error budget policy. A read never waits: it returns the last report computed
 * (null before the first) and starts a refresh in the background once that report is stale. A failed refresh keeps
 * the last report and logs why.
 */
export class ErrorBudget {
  private last: SloReport | null = null;
  private refreshing: Promise<void> | null = null;
  private tried: number | null = null;

  constructor(private readonly deps: ErrorBudgetDeps) {}

  /** The last report computed, refreshing it in the background when stale. */
  current(): SloReport | null {
    const now = this.deps.now().getTime();
    const every = this.deps.refreshMs ?? BUDGET_REFRESH_MS;
    if (!this.refreshing && (this.tried === null || now - this.tried >= every)) {
      this.tried = now;
      this.refreshing = this.refresh().finally(() => {
        this.refreshing = null;
      });
    }
    return this.last;
  }

  /** Waits for the refresh under way, if any (tests, shutdown). */
  async settled(): Promise<void> {
    await this.refreshing;
  }

  private async refresh(): Promise<void> {
    try {
      this.last = await this.deps.report();
    } catch (e) {
      this.deps.warn?.(`error budget: could not compute the SLO report, keeping the last one: ${String(e)}`);
    }
  }
}
