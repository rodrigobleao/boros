import { BOROS_SLUG, type Card } from "@boros/shared";
import type { SloId, SloReport } from "../slo/slo";

/**
 * The error budget policy (boros#1199): while any of boros's SLOs (apps/heart/src/slo) is burned, the boros project's
 * Ready cards put fix cards first, and feature cards wait until every SLO recovers. Other projects are untouched: the
 * SLOs measure boros itself. HEART-36's kill switch and circuit breakers stay separate.
 */
export interface BudgetPolicy {
  /** The burned SLOs, in their report order; never empty. */
  burned: readonly SloId[];
  /** Only the target of a named bite or a restart recovery, for this scheduling pass. */
  requestedCard?: string;
  /**
   * Cards holding a budget pass (boros#1351): started by a named bite, they keep it through their own automatic
   * retries, until a stop waits for a human or they finish.
   */
  passes?: ReadonlySet<string>;
}

/** The policy in force for a project's cards under the SLO report, or undefined when none is (no SLO burned). */
export function budgetPolicy(project: string, report: SloReport | null): BudgetPolicy | undefined {
  if (project !== BOROS_SLUG || !report?.burned) return undefined;
  const burned = report.slos.filter((s) => s.burned).map((s) => s.id);
  return burned.length > 0 ? { burned } : undefined;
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
  return `error budget burned (SLO ${policy.burned.join(", ")}): fix cards go first and features wait until it recovers`;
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
