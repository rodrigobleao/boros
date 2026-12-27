import type { CommitId } from "@boros/kernel";
import { leaveOutProcessesEnded } from "./events-left-out.ts";
import type { StoredEvent } from "./ports.ts";

export function lastSealedCommit(history: readonly StoredEvent[]): CommitId | undefined {
  const sealed = history.findLast(({ body }) => body.type === "StepSealed")?.body;
  return sealed?.type === "StepSealed" ? sealed.commit : undefined;
}

export function isFirstWaitForSealedCommit(history: readonly StoredEvent[], sealed: CommitId): boolean {
  const firstWait = history.find(
    ({ body }, index) =>
      body.type === "ChecksAwaited" && lastSealedCommit(history.slice(0, index)) === sealed,
  );
  return firstWait === leaveOutProcessesEnded(history).at(-1);
}
