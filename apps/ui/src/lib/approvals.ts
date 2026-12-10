import type {
  ApprovalTrain,
  ApproveBatchRequest,
  DropTo,
  QueueEntryView,
  QueueRemoval,
  QueueState,
} from "@boros/shared";

/** Where the Approvals page reads the cards waiting for the user and the merge queue (FIX-57). */
export const TRAIN_PATH = "/api/train";
export const TRAIN_KEY = ["train"] as const;
/** The page and the modal refresh the queue this often while open: its states change as CI runs. */
export const TRAIN_REFRESH_MS = 5_000;

/** A card's key in the batch: project and card id. */
export const entryKey = (e: { project: string; card: string }): string => `${e.project}/${e.card}`;

/** What the user chose for each card of an approval batch: kept unless dropped. */
export interface BatchChoice {
  dropped: Record<string, { to: DropTo; reason: string }>;
}

export const emptyChoice = (): BatchChoice => ({ dropped: {} });

export function drop(choice: BatchChoice, key: string, to: DropTo = "ready", reason = ""): BatchChoice {
  return { dropped: { ...choice.dropped, [key]: { to, reason } } };
}

export function keep(choice: BatchChoice, key: string): BatchChoice {
  const { [key]: _, ...rest } = choice.dropped;
  return { dropped: rest };
}

export function isKept(choice: BatchChoice, key: string): boolean {
  return choice.dropped[key] === undefined;
}

/** The cards the batch approves: every waiting card the user did not drop. */
export function keptCards(waiting: readonly QueueEntryView[], choice: BatchChoice): QueueEntryView[] {
  return waiting.filter((e) => isKept(choice, entryKey(e)));
}

/** "Approve 3 cards", "Approve 1 card", or "Drop all" when every card is dropped. */
export function approveLabel(waiting: readonly QueueEntryView[], choice: BatchChoice): string {
  const n = keptCards(waiting, choice).length;
  if (n === 0) return waiting.length > 0 ? "Drop all" : "Nothing to approve";
  return `Approve ${n} card${n === 1 ? "" : "s"}`;
}

/** The request one biometric confirmation sends: kept cards approved, dropped ones with where they go and why. */
export function batchRequest(waiting: readonly QueueEntryView[], choice: BatchChoice): ApproveBatchRequest {
  const waitingKeys = new Set(waiting.map(entryKey));
  return {
    approve: keptCards(waiting, choice).map((e) => ({ project: e.project, card: e.card })),
    drop: Object.entries(choice.dropped)
      .filter(([key]) => waitingKeys.has(key))
      .map(([key, d]) => {
        const slash = key.indexOf("/");
        const reason = d.reason.trim();
        return {
          project: key.slice(0, slash),
          card: key.slice(slash + 1),
          to: d.to,
          ...(reason ? { reason } : {}),
        };
      }),
  };
}

/** A queued card's live state, in words. */
export function stateLabel(entry: Pick<QueueEntryView, "state" | "note">): string {
  const base: Record<QueueState, string> = {
    approval: "Waiting for your approval",
    queued: "Queued",
    testing: "CI running",
    merging: "Merging",
  };
  return entry.note ? `${base[entry.state]}: ${entry.note}` : base[entry.state];
}

/** Why a card left the queue, in words. */
export function removalLabel(r: Pick<QueueRemoval, "outcome" | "reason">): string {
  switch (r.outcome) {
    case "merged":
      return "Merged";
    case "dropped":
      return `Dropped: ${r.reason}`;
    case "culprit":
      return `Removed, it turned CI red: ${r.reason}`;
    case "left":
      return `Left the queue: ${r.reason}`;
  }
}

/** Whether new approvals arrived since the user last saw the batch: the modal opens for them. */
export function newWaiting(train: ApprovalTrain | undefined, seen: ReadonlySet<string>): boolean {
  return (train?.waiting ?? []).some((e) => !seen.has(entryKey(e)));
}
