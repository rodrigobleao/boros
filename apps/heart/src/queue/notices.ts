import type { EventName } from "@boros/shared";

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
      this.notify(
        "card.high_risk_approval",
        `${only.card} needs your approval`,
        `High-risk change ready to merge: ${only.pr}`,
        `/p/${only.project}/board`,
      );
      return;
    }
    this.notify(
      "card.high_risk_approval",
      `${batch.length} cards need your approval`,
      batch.map((n) => `${n.card} ${n.title}`).join("\n"),
      "/approvals",
    );
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
