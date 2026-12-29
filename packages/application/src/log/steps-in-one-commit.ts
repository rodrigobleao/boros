import { type CommitId, FIRST_STEP } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

export function areStepsInOneCommit(history: readonly StoredEvent[]): boolean {
  let lastSealedStep = FIRST_STEP;
  let under: CommitId | undefined;
  let wasPutOnNewerTrunk = false;
  for (const { body } of history) {
    if (body.type === "StepSealed") lastSealedStep = body.step;
    if (body.type === "StreamReplanned") wasPutOnNewerTrunk = false;
    if (body.type === "StreamRebased") under = body.onto;
    if (body.type !== "RunSucceeded") continue;
    wasPutOnNewerTrunk ||= under !== undefined && body.base !== undefined && body.base !== under;
    under = body.base;
  }
  return wasPutOnNewerTrunk && lastSealedStep > FIRST_STEP;
}
