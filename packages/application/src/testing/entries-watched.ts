import {
  findHeadReadyToEnter,
  type GateOutcome,
  InstantSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { expect } from "vitest";
import { stateOf } from "../log/history.ts";
import { runUntilIdle } from "../service/run.ts";
import { ChecksWithTrunkReadApart } from "./checked-projects.ts";
import { type HandClock, handClock, sequentialIds, tickingClock } from "./clocks.ts";
import { readEntriesInLog } from "./entering-batch.ts";
import { PROJECT_WITH_ENTRY_GATE } from "./entry-gates.ts";
import { FakeWorld, type TestApplication, testApplication } from "./fakes.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { MemoryStore } from "./memory-store.ts";
import { letEnterTogether } from "./projects.ts";
import { SHARED_FILE } from "./put-in-batch.ts";
import { FakeRecords } from "./records.ts";
import { historyOf, oneStep, plan, statusOf } from "./requests.ts";

type Files = ReadonlyMap<string, string>;

export type RoundWatched = { readonly asked: "remote" | "sandbox"; readonly holds: readonly StreamId[] };
export type MoveWatched = { readonly entered: readonly StreamId[]; readonly passed: readonly string[] };

export type EntriesWatched = {
  readonly rounds: RoundWatched[];
  readonly moves: MoveWatched[];
  onRemote: (holds: readonly StreamId[]) => GateOutcome | Promise<GateOutcome>;
  onGate: (gate: string, holds: readonly StreamId[], stream: StreamId) => FakeGate;
  beforeTrunkMoves: () => void;
};

export const EVERY_CHECK = ["remote", "sandbox", "tests"];
export const ahead = StreamIdSchema.parse("stream-0");
export const nameStreams = (count: number): StreamId[] =>
  Array.from({ length: count }, (_, index) => StreamIdSchema.parse(`stream-${index + 1}`));

const describeFiles = (files: Files): string => JSON.stringify([...files].toSorted());

function listStreamsOfPaths(paths: readonly string[]): StreamId[] {
  const named = paths.flatMap((path) => /^src\/(stream-\d+)\.ts$/.exec(path)?.[1] ?? []);
  return named.map((stream) => StreamIdSchema.parse(stream)).toSorted();
}

function listStreamsNotInTrunk({ memory: { repository } }: FakeWorld, files: Files): StreamId[] {
  const trunk = repository.filesOf(repository.trunk);
  return listStreamsOfPaths([...files.keys()].filter((path) => !trunk.has(path)));
}

export function watchEntries(world: FakeWorld, checks: ChecksWithTrunkReadApart): EntriesWatched {
  const { memory } = world;
  const { repository } = memory;
  const passed = new Map<string, Set<string>>(EVERY_CHECK.map((check) => [check, new Set()]));
  const watched: EntriesWatched = {
    rounds: [],
    moves: [],
    onRemote: () => ({ kind: "passed" }),
    onGate: () => ({ kind: "passed" }),
    beforeTrunkMoves: () => undefined,
  };
  checks.judge = async (_project, commit) => {
    checks.judged.push(commit);
    const files = repository.filesOf(commit);
    const holds = listStreamsNotInTrunk(world, files);
    watched.rounds.push({ asked: "remote", holds });
    const outcome = await watched.onRemote(holds);
    if (outcome.kind === "passed") passed.get("remote")?.add(describeFiles(files));
    return outcome;
  };
  world.onGate = ({ name }, _seen, { workspace }) => {
    const files = memory.filesIn(workspace.path) ?? new Map<string, string>();
    const holds = listStreamsNotInTrunk(world, files);
    if (name === "sandbox") watched.rounds.push({ asked: name, holds });
    const outcome = watched.onGate(name, holds, workspace.stream);
    if (outcome.kind === "passed") passed.get(name)?.add(describeFiles(files));
    return outcome;
  };
  const noteMove = async <Outcome>(order: () => Promise<Outcome>): Promise<Outcome> => {
    watched.beforeTrunkMoves();
    const before = { trunk: world.trunk, files: repository.filesOf(world.trunk) };
    const outcome = await order();
    if (world.trunk === before.trunk) return outcome;
    const files = repository.filesOf(world.trunk);
    const entered = listStreamsOfPaths([...files.keys()].filter((path) => !before.files.has(path)));
    const passedBy = EVERY_CHECK.filter((check) => passed.get(check)?.has(describeFiles(files)));
    watched.moves.push({ entered, passed: passedBy });
    return outcome;
  };
  const integrate = world.integrate.bind(world);
  const { moveTrunkToLastOfBatch } = world;
  world.integrate = (...order) => noteMove(() => integrate(...order));
  world.moveTrunkToLastOfBatch = (...order) => noteMove(() => moveTrunkToLastOfBatch(...order));
  return watched;
}

const LONGER_THAN_ANY_PAUSE_MS = 60 * 60_000;

function tickingClockThatAdvances(): HandClock {
  const [ticking, advanced] = [tickingClock(), handClock(0)];
  return {
    now: () => InstantSchema.parse(ticking.now() + advanced.now()),
    advance: (ms) => advanced.advance(ms),
  };
}

export type ShopBehindOne = {
  readonly app: TestApplication;
  readonly watched: EntriesWatched;
  readonly startBoros: (ids: string, streamsEnteringTogether: number) => TestApplication;
  readonly goOn: (boros?: TestApplication) => Promise<void>;
};

async function letOthersJoinWhileOneEnters(
  app: TestApplication,
  streams: readonly StreamId[],
): Promise<void> {
  const { world } = app;
  const { integrate } = world;
  world.integrate = async () => {
    throw new Error("The remote did not answer.");
  };
  for (const stream of [ahead, ...streams]) {
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("integrating");
  }
  Object.assign(world, { integrate });
}

export async function openShopBehindOne(
  streams: readonly StreamId[],
  streamsEnteringTogether: number,
  changeSharedFile: readonly StreamId[] = [],
): Promise<ShopBehindOne> {
  const [world, store, clock] = [new FakeWorld(), new MemoryStore(), tickingClockThatAdvances()];
  const [checks, records] = [new ChecksWithTrunkReadApart(), new FakeRecords()];
  const startBoros = (ids: string, number: number) =>
    testApplication({
      ...{ world, store, clock, checks, records, project: PROJECT_WITH_ENTRY_GATE },
      policy: letEnterTogether(number),
      ids: sequentialIds(ids),
    });
  const app = startBoros("first", streamsEnteringTogether);
  const watched = watchEntries(world, checks);
  const answer = world.onRun;
  world.onRun = (request) => {
    const { stream, path } = request.workspace;
    if (changeSharedFile.includes(stream)) world.memory.write(path, SHARED_FILE, `of ${stream}\n`);
    return answer(request);
  };
  await letOthersJoinWhileOneEnters(app, streams);
  watched.rounds.length = 0;
  const goOn = async (boros = app) => {
    clock.advance(LONGER_THAN_ANY_PAUSE_MS);
    await runUntilIdle(boros);
  };
  return { app, watched, startBoros, goOn };
}

export const listEntered = ({ moves }: EntriesWatched) => moves.map(({ entered }) => entered);

export async function listOrderOfEntry(app: TestApplication): Promise<StreamId[]> {
  return (await readEntriesInLog(app)).map(({ stream }) => stream);
}

export async function listEntriesByTurnInLine(app: TestApplication): Promise<StreamId[]> {
  const joined = await Promise.all(
    (await listOrderOfEntry(app)).map(async (stream) => {
      const history = await historyOf(app, stream);
      const wasInLine = (events: number) =>
        findHeadReadyToEnter(stateOf(history.slice(0, events))) !== undefined;
      const lastOutside = history.findLastIndex(
        (_, index) => index < history.length - 1 && !wasInLine(index) && wasInLine(index + 1),
      );
      return { stream, at: history[lastOutside]?.meta.occurredAt ?? 0 };
    }),
  );
  return joined.toSorted((one, other) => one.at - other.at).map(({ stream }) => stream);
}
