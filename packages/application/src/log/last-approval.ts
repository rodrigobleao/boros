import { ABSENT, type CommitId, evolve, type StreamState } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

function isClashTold(state: StreamState, { body }: StoredEvent): boolean {
  if (body.type === "AnalystAskedAtLadderEnd") return body.feedback.kind === "conflict";
  // why: work on its way to the trunk still holds the clash that an approval settled; held by "has no clash since when one was settled before the approval and the trunk refused the change for another reason"
  return state.status === "ready" && state.feedback?.kind === "conflict";
}

export type LastApproval = Readonly<{ commit: CommitId; hasClashedSince: boolean }>;

export function findLastApproval(history: readonly StoredEvent[]): LastApproval | undefined {
  let state: StreamState = ABSENT;
  let assessed: LastApproval | undefined;
  let approval: LastApproval | undefined;
  for (const event of history) {
    state = evolve(state, event.body);
    if (approval !== undefined && isClashTold(state, event))
      approval = { ...approval, hasClashedSince: true };
    switch (event.body.type) {
      case "ChangeAssessed":
        assessed = { commit: event.body.head, hasClashedSince: false };
        break;
      case "ReviewPassed":
        approval = assessed;
        break;
      case "ReviewRejected":
      case "StreamReplanned":
        approval = undefined;
    }
  }
  return approval;
}
