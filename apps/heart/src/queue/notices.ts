import type { EventName } from "@boros/shared";
import { headline, LINE_MAX, notice } from "../notifications/format";

/** Approval requests arriving within this time of the first are told together. */
export const APPROVAL_BATCH_MS = 60_000;

/** A card that started waiting for the user's approval. */
export interface ApprovalNotice {
  project: string;
  card: string;
  title: string;
  pr: string;
}

/**
 * Approval requests arrive as one notification (FIX-57): cards that start waiting for the user's approval within
 * `windowMs` of each other are told together, and the notification opens the Approvals page where one modal
 * approves them all. A lone card keeps its own notification, linked to its project's board.
 */
export class ApprovalNotices {
  private pending: ApprovalNotice[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly notify: (event: EventName, title: string, body: string, url?: string) => void,
    private readonly windowMs: number,
  ) {}

  add(notice: ApprovalNotice): void {
    this.pending = [
      ...this.pending.filter((n) => !(n.project === notice.project && n.card === notice.card)),
      notice,
    ];
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.windowMs);
    this.timer.unref?.();
  }

  /** Send what waits now as one notification. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.pending;
    this.pending = [];
    const only = batch[0];
    if (!only) return;
    if (batch.length === 1) {
      const { subject, step } = splitStep(only.title);
      const one = notice(
        headline(subject, "needs your approval"),
        step ? `This card ${step}.` : "A high-risk change is ready to merge.",
        "Review it and approve.",
      );
      this.notify("card.high_risk_approval", one.title, one.body, `/p/${only.project}/board`);
      return;
    }
    // Each card's irreversible step is told, never hidden behind a count: a list of steps, then where to see each.
    const steps = [
      ...new Set(batch.map((n) => splitStep(n.title).step).filter((s): s is string => s !== null)),
    ];
    const many = notice(
      `${batch.length} cards need your approval`,
      steps.length > 0
        ? `Waiting because ${fitSteps(steps.map((s) => s.replace(/^waits for you because /, "")))}.`
        : batch.map((n) => splitStep(n.title).subject).join(", "),
      "Open Approvals to review each one.",
    );
    this.notify("card.high_risk_approval", many.title, many.body, "/approvals");
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * A waiting card's title is `<short title> (<the irreversible step>)` when the runner names the step. The step may hold
 * one level of parentheses of its own (`it changes the Constitution (brain/constitution.md)`, scheduler/risk.ts).
 */
function splitStep(title: string): { subject: string; step: string | null } {
  const m = title.match(/^(.*?) \(((?:[^()]|\([^()]*\))+)\)$/);
  return m ? { subject: m[1] ?? title, step: m[2] ?? null } : { subject: title, step: null };
}

/**
 * The steps joined on one line of the notification: when they do not all fit in a line, the last ones become a count,
 * so the line is never clipped through a step.
 */
function fitSteps(steps: string[]): string {
  const lead = "Waiting because ".length;
  for (let shown = steps.length; shown > 0; shown--) {
    const rest = steps.length - shown;
    const text = steps.slice(0, shown).join("; ") + (rest > 0 ? ` and ${rest} more` : "");
    if (lead + text.length + 1 <= LINE_MAX) return text;
  }
  return `${steps.length} irreversible steps`;
}
