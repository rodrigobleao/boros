import { BOROS_SLUG, type Card } from "@boros/shared";
import type { SloId, SloReport, SloResult } from "../slo/slo";

/**
 * The error budget policy (boros#1199): while any of boros's SLOs (apps/heart/src/slo) is burned, the boros project's
 * Ready cards put fix cards first, and feature cards wait until every SLO recovers. An SLO holds only while it is
 * burned over its long window and still burning over its short one (boros#1375): one that is under target again over
 * the short window is recovering, and holds nothing. Other projects are untouched: the SLOs measure boros itself.
 * HEART-36's kill switch and circuit breakers stay separate.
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
}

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

/** A card's place under the policy: a fix (0) goes before any other type (1); without a policy, all are equal. */
export function budgetFirst(card: Card, policy: BudgetPolicy | undefined): number {
  return policy && card.type !== "fix" ? 1 : 0;
}

/**
 * Why a card waits for the error budget, or null: under the policy, a feature card waits until the SLOs recover,
 * unless a bite or a restart asked for it now, or it holds a budget pass (boros#1351).
 */
export function budgetHold(card: Card, policy: BudgetPolicy | undefined): string | null {
  if (!policy || card.type !== "feat" || policy.requestedCard === card.id || policy.passes?.has(card.id))
    return null;
  const slos = policy.burns ? policy.burns.map(burnText).join("; ") : policy.burned.join(", ");
  return `error budget burned (SLO ${slos}): fix cards go first and features wait until it recovers`;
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
