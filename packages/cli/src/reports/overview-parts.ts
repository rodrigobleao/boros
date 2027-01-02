import {
  changedNothing,
  countWithNoun,
  type PositionInEntryLine,
  type StoredEvent,
  withoutTerminalSequences,
} from "@boros/application";
import {
  areBothRoundsAwaited,
  type CommitId,
  isUnheldRoundBesideChecks,
  type NamesOfParts,
  type PartOfRequest,
  type StreamState,
} from "@boros/kernel";
import { shortCommitShown } from "../history/history-words.ts";

const REQUEST_HELD_ALREADY = "the request already held, nothing was changed";

export function describeMergedStream(commit: CommitId, history: readonly StoredEvent[]): string {
  const merged = `merged at ${shortCommitShown(commit)}`;
  return changedNothing(history) ? `${merged}: ${REQUEST_HELD_ALREADY}` : merged;
}

export function describePartsOfDivided(parts: NamesOfParts): string {
  return withoutTerminalSequences(
    `divided in ${countWithNoun(parts.length, "part")}, each a stream of its own: ${parts.join("; ")}`,
  );
}

export function describePositionInEntryLine(found: PositionInEntryLine | undefined): string {
  if (found === undefined) return "";
  const { position, streamsInLine, entersWith } = found;
  const others = entersWith === undefined ? "" : `, entering together with ${entersWith.join(", ")}`;
  return `, ${position} of ${streamsInLine} in the line to the trunk${others}`;
}

export function describeWaitOnTopOfTrunk(state: StreamState): string {
  if (areBothRoundsAwaited(state))
    return "waiting for the checks at the remote and for its last gates before the trunk";
  return isUnheldRoundBesideChecks(state) ? "waiting for the checks at the remote" : state.status;
}

export function describeWaitToBeSent(
  state: StreamState,
  roundsAhead: number | undefined,
): string | undefined {
  if (roundsAhead === undefined) return undefined;
  const ahead = roundsAhead === 0 ? "no round" : countWithNoun(roundsAhead, "round");
  const waiting = `waiting to be sent to the checks at the remote, ${ahead} ahead of it`;
  if (state.status !== "verifying") return waiting;
  return `${waiting}, step ${state.step + 1} of ${state.plan.length}, attempt ${state.attempt}`;
}

export function describePlaceAsPart(part: PartOfRequest | undefined): string {
  if (part === undefined) return "";
  return withoutTerminalSequences(`  part ${part.number} of ${part.count} of ${part.original}`);
}
