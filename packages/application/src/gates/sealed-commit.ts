import type { CommitId } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import type { StoredEvent } from "../ports.ts";

export function lastSealedCommit(history: readonly StoredEvent[]): CommitId | undefined {
  const sealed = history.findLast(({ body }) => body.type === "StepSealed")?.body;
  return sealed?.type === "StepSealed" ? sealed.commit : undefined;
}

export function isSealedByBoros(history: readonly StoredEvent[], commit: CommitId): boolean {
  const sealed = new Set<CommitId>();
  let head: CommitId | undefined;
  for (const { body } of history) {
    if (body.type !== "StepSealed" && body.type !== "StreamRebased") continue;
    const next = body.type === "StepSealed" ? body.commit : body.head;
    const isMadeFromSealed =
      body.type === "StreamRebased" && body.onto !== undefined && head !== undefined && sealed.has(head);
    if (body.type === "StepSealed" || isMadeFromSealed) sealed.add(next);
    head = next;
  }
  return sealed.has(commit);
}

export function isFirstWaitForSealedCommit(history: readonly StoredEvent[], sealed: CommitId): boolean {
  const firstWait = history.find(
    ({ body }, index) =>
      body.type === "ChecksAwaited" && lastSealedCommit(history.slice(0, index)) === sealed,
  );
  return firstWait === leaveOutEventsBesideWork(history).at(-1);
}
