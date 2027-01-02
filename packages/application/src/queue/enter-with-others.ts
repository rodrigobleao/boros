import type { Effect, EntryBatch, GateOutcome } from "@boros/kernel";
import { isStillPending } from "../agent/work.ts";
import { namingWhatPassed } from "../gates/carry-out-gates.ts";
import { listUnheldGates } from "../gates/gate-request.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { recordChangeAndKeepPlace } from "../merge/change-record.ts";
import {
  forgetThatIntegrationsBegan,
  listWorkOfIntegrations,
  type PolicyOfEntry,
  recordThatIntegrationBegan,
} from "../merge/entry-line.ts";
import { type ReaderOfLineOfProject, readLineOfProject } from "../merge/take-back-from-other.ts";
import type { RoundOwed } from "../merge/way-onto-trunk.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { type EndOfEffect, keepBatchAsLineHasIt, TURN_ENDED } from "./judge-last-of-batch.ts";

type StreamOfBatch = EntryBatch["standing"][number];

type EntryWithOthers = {
  readonly batch: readonly StreamOfBatch[];
  readonly own: StreamOfBatch;
  readonly last: StreamOfBatch;
  readonly before: StreamOfBatch | undefined;
};

type WorkAnsweredByPass = Extract<Effect, { kind: "RunGates" | "AwaitChecks" }>;

const MAY_NOT_MOVE_TRUNK: RoundOwed = { kind: "round_owed" };

async function findEntryInTurn(
  tx: ReaderOfLineOfProject,
  { stream, origin }: PendingEffect,
  policy: PolicyOfEntry,
): Promise<EntryWithOthers | undefined> {
  const line = await readLineOfProject(tx, origin, policy);
  if (line?.goingOn.first !== stream) return undefined;
  const { batch } = line.known;
  if (batch.stage !== "passed" && batch.stage !== "entering") return undefined;
  const { standing } = batch;
  const [first, ...others] = standing;
  const own = others.find((each) => each.stream === stream) ?? first;
  const before = standing[standing.indexOf(own) - 1];
  return { batch: standing, own, before, last: others.at(-1) ?? first };
}

function describePassOfLast(
  project: ProjectConfig,
  effect: WorkAnsweredByPass,
  { head: commit }: StreamOfBatch,
): GateOutcome {
  if (effect.kind === "RunGates")
    return { kind: "passed", commit, gates: listUnheldGates(project).map(({ name }) => name) };
  const judged = project.checks ? ({ commit, remote: true } as const) : { commit };
  return namingWhatPassed({ kind: "passed" }, project, judged);
}

function answerWhatEachStillWaitsFor(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<void> {
  return app.store.transaction(async (tx) => {
    const entry = await findEntryInTurn(tx, pending, app.policy);
    if (entry === undefined) return;
    for (const { id, origin, stream, effect } of await listWorkOfIntegrations(tx, entry.batch)) {
      if (effect.kind !== "RunGates" && effect.kind !== "AwaitChecks") continue;
      const outcome = describePassOfLast(project, effect, entry.last);
      await tx.completeEffect(id);
      const report = { type: "ReportGates", ask: effect.ask, outcome } as const;
      await handleCommand(app, tx, systemCommandMeta(app, origin), stream, report);
    }
  });
}

function beginToEnterUnlessUndone(
  { store, policy }: Pick<Application, "policy" | "store">,
  pending: PendingEffect,
): Promise<EntryWithOthers | undefined> {
  return store.transaction(async (tx) => {
    // why: a stream whose wait was just answered goes on by the work that the answer asked for, under a new name; held by "are answered as passed, whatever each still waits for, with the commit that was judged"
    if (!(await isStillPending(tx, pending))) return undefined;
    const entry = await findEntryInTurn(tx, pending, policy);
    if (entry === undefined) return undefined;
    for (const each of await listWorkOfIntegrations(tx, entry.batch))
      await recordThatIntegrationBegan(tx, each);
    await keepBatchAsLineHasIt(tx, pending, policy, { kind: "began_to_enter", head: entry.last.head });
    return entry;
  });
}

function makeBatchAgain(
  { store, policy }: Pick<Application, "policy" | "store">,
  pending: PendingEffect,
  { batch }: EntryWithOthers,
): Promise<EndOfEffect> {
  return store.transaction(async (tx) => {
    await forgetThatIntegrationsBegan(tx, batch);
    await keepBatchAsLineHasIt(tx, pending, policy, { kind: "trunk_moved_from_outside" });
    return TURN_ENDED;
  });
}

async function openRecordOfEach(
  app: Application,
  project: ProjectConfig,
  { origin }: PendingEffect,
  { batch, last }: EntryWithOthers,
): Promise<void> {
  for (const { stream, head } of batch) {
    const isTakenToRemote = stream === last.stream;
    await recordChangeAndKeepPlace(app, project, { stream, origin, head, isTakenToRemote });
  }
}

async function takeTrunkToLast(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  entry: EntryWithOthers,
): Promise<boolean> {
  const { stream, head } = entry.last;
  await openRecordOfEach(app, project, pending, entry);
  return (await app.workspaces.moveTrunkToLastOfBatch(project, stream, head)).kind === "in_trunk";
}

async function isStillInTrunk(
  { workspaces }: Pick<Application, "workspaces">,
  project: ProjectConfig,
  { stream, head }: StreamOfBatch,
  before: StreamOfBatch,
): Promise<boolean> {
  // why: the order that merges it fails for one that stands on another which was forced out of the trunk, and this one moves nothing that is in its place; held by "is made again of those left when its work was forced out of the trunk, and carries none of that there"
  const place = { kind: "commit", commit: before.head } as const;
  return (await workspaces.putOwnCommitsOnTopOf(project, stream, head, place)).kind === "in_trunk";
}

export async function enterTrunkWithOthers(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
): Promise<EndOfEffect> {
  await answerWhatEachStillWaitsFor(app, project, pending);
  const entry = await beginToEnterUnlessUndone(app, pending);
  if (entry === undefined) return TURN_ENDED;
  const { batch, own, before, last } = entry;
  const isInTrunk =
    before === undefined
      ? await takeTrunkToLast(app, project, pending, entry)
      : await isStillInTrunk(app, project, own, before);
  if (!isInTrunk) return makeBatchAgain(app, pending, entry);
  const entered = await app.workspaces.integrate(project, own.stream, own.head, MAY_NOT_MOVE_TRUNK);
  if (entered.kind !== "merged") return makeBatchAgain(app, pending, entry);
  const enteredWith = batch.map(({ stream }) => stream).filter((stream) => stream !== own.stream);
  return {
    type: "ReportIntegration",
    outcome: { kind: "merged", commit: own.head, enteredWith, trunkMovedTo: last.head },
  };
}
