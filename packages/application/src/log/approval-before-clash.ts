import { ABSENT, type CommitId, evolve, type StreamState } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

function isClashTold(state: StreamState, { body }: StoredEvent): boolean {
  if (body.type === "AnalystAskedAtLadderEnd") return body.feedback.kind === "conflict";
  // why: work on its way to the trunk still holds the clash that an approval settled; held by "is none when a clash was settled before the approval and the trunk refused the change for another reason since"
  return state.status === "ready" && state.feedback?.kind === "conflict";
}

export function findCommitApprovedBeforeClash(history: readonly StoredEvent[]): CommitId | undefined {
  let state: StreamState = ABSENT;
  let assessed: CommitId | undefined;
  let approved: CommitId | undefined;
  let clash: StoredEvent | undefined;
  for (const event of history) {
    state = evolve(state, event.body);
    if (isClashTold(state, event)) clash = event;
    switch (event.body.type) {
      case "ChangeAssessed":
        assessed = event.body.head;
        break;
      case "ReviewPassed":
        approved = assessed;
        clash = undefined;
        break;
      case "ReviewRejected":
      case "StreamReplanned":
        approved = undefined;
    }
  }
  return clash === undefined ? undefined : approved;
}
