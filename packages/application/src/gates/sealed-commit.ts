import type { CommitId } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import type { StoredEvent } from "../ports.ts";

export function lastCommitOfBranch(history: readonly StoredEvent[]): CommitId | undefined {
  const last = history.findLast(({ body }) => body.type === "StepSealed" || body.type === "StreamRebased");
  if (last?.body.type === "StreamRebased") return last.body.head;
  return last?.body.type === "StepSealed" ? last.body.commit : undefined;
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

export function isFirstWaitForBranchCommit(history: readonly StoredEvent[], commit: CommitId): boolean {
  const firstWait = history.find(
    ({ body }, index) =>
      (body.type === "ChecksAwaited" || body.type === "OwedRoundAwaited") &&
      lastCommitOfBranch(history.slice(0, index)) === commit,
  );
  return firstWait === leaveOutEventsBesideWork(history).at(-1);
}
