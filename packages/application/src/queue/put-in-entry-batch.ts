import {
  type CommitId,
  CommitIdSchema,
  chooseNextOfEntryBatch,
  findHeadReadyToEnter,
  type KnownOfEntryBatch,
  keepEntryBatchAfter,
  type StreamId,
  type WhatStreamDoesInBatch,
} from "@boros/kernel";
import { logOf } from "../log/log.ts";
import {
  type EntryLineByBatch,
  forgetThatIntegrationsBegan,
  isPartOfIntegration,
  type PolicyOfEntry,
} from "../merge/entry-line.ts";
import { type ReaderOfLineOfProject, readLineOfProject } from "../merge/take-back-from-other.ts";
import type { PlaceForStream } from "../merge/way-onto-trunk.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { enterTrunkWithOthers } from "./enter-with-others.ts";
import {
  type EndOfEffect,
  judgeLastForWholeBatch,
  type KeeperOfLineOfProject,
  keepBatchAsLineHasIt,
  TURN_ENDED,
} from "./judge-last-of-batch.ts";

type StreamToPut = {
  readonly kind: "is_put";
  readonly place: PlaceForStream;
  readonly head: CommitId;
};

type StreamJudgedForAll = { readonly kind: "is_judged_for_all"; readonly head: CommitId };

type StreamEntersWithOthers = { readonly kind: "enters_with_others" };

export type TurnInEntryBatch =
  { readonly kind: "goes_on_alone" } | StreamToPut | StreamJudgedForAll | StreamEntersWithOthers;

const GOES_ON_ALONE: TurnInEntryBatch = { kind: "goes_on_alone" };

function isRoundOnNewPlace({ effect }: PendingEffect): boolean {
  return effect.kind === "RunGates" && effect.purpose === "integration";
}

function findPlaceToPut(does: WhatStreamDoesInBatch): PlaceForStream | undefined {
  switch (does.kind) {
    case "put_on_trunk":
      return { kind: "trunk" };
    case "put_on_last":
      return { kind: "commit", commit: does.on };
    default:
      return undefined;
  }
}

function findTurnOfOneJudged({ does, known }: EntryLineByBatch): TurnInEntryBatch {
  const [, ...others] = known.batch.standing;
  const last = others.at(-1);
  if (last === undefined) return GOES_ON_ALONE;
  return does.kind === "enter"
    ? { kind: "enters_with_others" }
    : { kind: "is_judged_for_all", head: last.head };
}

function markAsPutOnAnother(known: KnownOfEntryBatch, stream: StreamId): KnownOfEntryBatch {
  const { batch } = known;
  const others = batch.putOnAnother.filter((each) => each !== stream);
  return { ...known, batch: { ...batch, putOnAnother: [...others, stream] } };
}

function keepBatchWithoutStream(known: KnownOfEntryBatch, stream: StreamId): KnownOfEntryBatch {
  const after = keepEntryBatchAfter(known, { kind: "left", stream });
  // why: the work of a stream that was refused on the trunk itself waits for nobody, and the batch that begins after it would hold it back; held by "is mended at once when it was refused on the trunk, while the next ones are put there"
  return after.batch.standing.length > 0 ? after : { ...after, batch: { ...after.batch, left: [] } };
}

function keepBatchOnceLastEntered(known: KnownOfEntryBatch, head: CommitId): KnownOfEntryBatch {
  const passed = keepEntryBatchAfter(known, { kind: "passed", head });
  return keepEntryBatchAfter(passed, { kind: "began_to_enter", head });
}

function closeBatchOfOneAlone(
  { goingOn, known }: EntryLineByBatch,
  head: CommitId,
  { streamsEnteringTogether }: PolicyOfEntry,
): KnownOfEntryBatch | undefined {
  // why: a branch that holds commits of another stream may not go to the trunk whole, so it is put there first; held by "is put on the trunk with its own commits first when its branch holds those of another"
  if (known.batch.putOnAnother.includes(goingOn.first)) return undefined;
  const put = keepEntryBatchAfter(known, { kind: "put_on_trunk", stream: goingOn.first, head });
  const next = chooseNextOfEntryBatch(goingOn, put, streamsEnteringTogether);
  return next.does.kind === "judged_as_last" ? next.known : undefined;
}

async function readHeadReadyToEnter(
  tx: Pick<WorkTransaction, "eventsOf">,
  stream: StreamId,
): Promise<CommitId | undefined> {
  return findHeadReadyToEnter((await logOf(tx, stream)).state);
}

async function strikeStandingOutsideLine(
  tx: KeeperOfLineOfProject,
  { stream, origin }: PendingEffect,
): Promise<void> {
  const known = await tx.knownOfEntryBatchIn(origin);
  if (!known?.batch.standing.some((each) => each.stream === stream)) return;
  if ((await readHeadReadyToEnter(tx, stream)) === undefined)
    await tx.keepKnownOfEntryBatch(origin, keepBatchWithoutStream(known, stream));
}

async function takeTurnInLine(
  tx: KeeperOfLineOfProject,
  pending: PendingEffect,
  line: EntryLineByBatch,
  policy: PolicyOfEntry,
): Promise<TurnInEntryBatch | undefined> {
  const { stream, origin } = pending;
  if (line.goingOn.first !== stream) return undefined;
  const { does, known } = line;
  const place = findPlaceToPut(does);
  if (place === undefined) {
    await tx.keepKnownOfEntryBatch(origin, known);
    return findTurnOfOneJudged(line);
  }
  const head = CommitIdSchema.parse(await readHeadReadyToEnter(tx, stream));
  const closed = closeBatchOfOneAlone(line, head, policy);
  if (closed !== undefined) {
    // why: one that is still being judged on the trunk does not stand yet, and whoever joins the line meanwhile may follow it; held by "lets one that joins the line during the gates of the first follow it"
    if (!isRoundOnNewPlace(pending)) await tx.keepKnownOfEntryBatch(origin, closed);
    return GOES_ON_ALONE;
  }
  await tx.keepKnownOfEntryBatch(origin, place.kind === "commit" ? markAsPutOnAnother(known, stream) : known);
  return { kind: "is_put", place, head };
}

export async function takeTurnInEntryBatch(
  tx: KeeperOfLineOfProject,
  pending: PendingEffect,
  policy: PolicyOfEntry,
): Promise<TurnInEntryBatch | undefined> {
  const { stream, origin } = pending;
  if (!isPartOfIntegration(pending)) {
    await strikeStandingOutsideLine(tx, pending);
    return GOES_ON_ALONE;
  }
  const isBatchMade = policy.streamsEnteringTogether > 1 || (await tx.knownOfEntryBatchIn(origin));
  if (!isBatchMade) return GOES_ON_ALONE;
  const line = await readLineOfProject(tx, origin, policy);
  const isInLine = line?.inTurn.includes(stream);
  return line !== undefined && isInLine ? takeTurnInLine(tx, pending, line, policy) : GOES_ON_ALONE;
}

async function findLineWithSamePlace(
  tx: ReaderOfLineOfProject,
  { stream, origin }: PendingEffect,
  place: PlaceForStream,
  policy: PolicyOfEntry,
): Promise<EntryLineByBatch | undefined> {
  const line = await readLineOfProject(tx, origin, policy);
  if (line?.goingOn.first !== stream) return undefined;
  return JSON.stringify(findPlaceToPut(line.does)) === JSON.stringify(place) ? line : undefined;
}

async function answerUnlessPlaceChanged(
  { store, policy }: Pick<Application, "policy" | "store">,
  pending: PendingEffect,
  place: PlaceForStream,
  answer: EndOfEffect,
): Promise<EndOfEffect> {
  const line = await store.transaction((tx) => findLineWithSamePlace(tx, pending, place, policy));
  return line === undefined ? TURN_ENDED : answer;
}

async function keepThatStreamStands(
  { store, policy }: Pick<Application, "policy" | "store">,
  pending: PendingEffect,
  { place, head }: StreamToPut,
): Promise<void> {
  const { stream, origin } = pending;
  await store.transaction(async (tx) => {
    const line = await findLineWithSamePlace(tx, pending, place, policy);
    if (line === undefined) return;
    const stands =
      place.kind === "commit"
        ? ({ kind: "put_on_last", stream, head, on: place.commit } as const)
        : ({ kind: "put_on_trunk", stream, head } as const);
    await tx.keepKnownOfEntryBatch(origin, keepEntryBatchAfter(line.known, stands));
    await keepBatchAsLineHasIt(tx, pending, policy);
  });
}

async function putStreamInPlace(
  app: Pick<Application, "policy" | "store" | "workspaces">,
  project: ProjectConfig,
  { pending, turn }: { readonly pending: PendingEffect; readonly turn: StreamToPut },
  goOnAsToday: () => Promise<EndOfEffect>,
): Promise<EndOfEffect> {
  const { place, head } = turn;
  const outcome = await app.workspaces.putOwnCommitsOnTopOf(project, pending.stream, head, place);
  switch (outcome.kind) {
    case "in_trunk":
      return goOnAsToday();
    case "rebased":
      return { type: "ReportIntegration", outcome };
    case "conflict":
      return answerUnlessPlaceChanged(app, pending, place, { type: "ReportIntegration", outcome });
    case "on_top":
      if (isRoundOnNewPlace(pending))
        return answerUnlessPlaceChanged(app, pending, place, await goOnAsToday());
      await keepThatStreamStands(app, pending, turn);
      return TURN_ENDED;
  }
}

export async function goOnInEntryBatch(
  app: Application,
  project: ProjectConfig,
  { pending, turn }: { readonly pending: PendingEffect; readonly turn: TurnInEntryBatch },
  goOnAsToday: () => Promise<EndOfEffect>,
): Promise<EndOfEffect> {
  switch (turn.kind) {
    case "goes_on_alone":
      return goOnAsToday();
    case "is_put":
      return putStreamInPlace(app, project, { pending, turn }, goOnAsToday);
    case "is_judged_for_all":
      return judgeLastForWholeBatch(app, project, { pending, head: turn.head }, goOnAsToday);
    case "enters_with_others":
      return enterTrunkWithOthers(app, project, pending);
  }
}

async function undoEntryThatFirstLeaves(
  tx: KeeperOfLineOfProject & Pick<WorkTransaction, "postponeEffect">,
  known: KnownOfEntryBatch,
  stream: StreamId,
): Promise<KnownOfEntryBatch> {
  const { stage, standing } = known.batch;
  if (stage !== "entering" || standing[0].stream !== stream) return known;
  await forgetThatIntegrationsBegan(tx, standing);
  return keepEntryBatchAfter(known, { kind: "trunk_moved_from_outside" });
}

export async function keepBatchAfterReport(
  tx: KeeperOfLineOfProject & Pick<WorkTransaction, "postponeEffect">,
  pending: PendingEffect,
  policy: PolicyOfEntry,
): Promise<void> {
  const { stream, origin } = pending;
  const known = isPartOfIntegration(pending) ? await tx.knownOfEntryBatchIn(origin) : undefined;
  if (known === undefined) return;
  const { state } = await logOf(tx, stream);
  const head = findHeadReadyToEnter(state);
  const standing = known.batch.standing.find((each) => each.stream === stream);
  if (head === undefined) {
    // why: how many may enter together grows only from an entry that the record tells from a stream that left; held by "lets two enter together after one entered alone"
    const hasEntered = standing !== undefined && state.status === "merged";
    const keptSince = hasEntered
      ? keepBatchOnceLastEntered(known, standing.head)
      : await undoEntryThatFirstLeaves(tx, known, stream);
    await tx.keepKnownOfEntryBatch(origin, keepBatchWithoutStream(keptSince, stream));
  } else if (standing !== undefined && standing.head !== head) {
    await tx.keepKnownOfEntryBatch(origin, keepEntryBatchAfter(known, { kind: "trunk_moved_from_outside" }));
  }
  await keepBatchAsLineHasIt(tx, pending, policy);
}
