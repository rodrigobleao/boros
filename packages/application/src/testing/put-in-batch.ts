import { type CommitId, PolicySchema, type StreamId } from "@boros/kernel";
import type { WorkStore } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import { keepByHand, noteIntegrationsThatFail, readKnown } from "./batches-kept.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { handClock, sequentialIds } from "./clocks.ts";
import { first, second, third } from "./entry-line.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { MemoryStore } from "./memory-store.ts";
import { letEnterTogether } from "./projects.ts";
import { FakeRecords } from "./records.ts";
import { oneStep, plan } from "./requests.ts";
import { sayUrgency } from "./urgency.ts";

const LONGER_THAN_ANY_PAUSE_MS = 60 * 60_000;
const MOST_ENTERING_TOGETHER = 16;
export const SHARED_FILE = "src/shared.ts";
export const THREE = [first, second, third];

export const ONE_TRY_OF_EACH_GATE = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });

export type ShopToPut = {
  readonly app: TestApplication;
  readonly checks: ChecksWithTrunkReadApart;
  readonly records: FakeRecords;
  readonly putOn: [StreamId, CommitId | "trunk"][];
  readonly putWhole: StreamId[];
  readonly startBoros: (ids: string) => TestApplication;
  readonly letPauseEnd: () => void;
  readonly goOn: (boros?: TestApplication) => Promise<void>;
};

type PartsOfShop = Partial<Pick<NonNullable<Parameters<typeof testApplication>[0]>, "project" | "policy">>;

type WhatIsInLine = PartsOfShop & {
  readonly streams?: readonly StreamId[];
  readonly urgent?: StreamId;
  readonly changeSharedFile?: readonly StreamId[];
  readonly areUnheldGatesAway?: boolean;
};

function watchOrdersToTrunk(world: FakeWorld): Pick<ShopToPut, "putOn" | "putWhole"> {
  const [putOn, putWhole]: [ShopToPut["putOn"], StreamId[]] = [[], []];
  const { putOwnCommitsOnTopOf, putOnTopOfTrunk } = world;
  const integrate = world.integrate.bind(world);
  world.putOwnCommitsOnTopOf = (project, stream, verified, place) => {
    putOn.push([stream, place.kind === "trunk" ? "trunk" : place.commit]);
    return putOwnCommitsOnTopOf(project, stream, verified, place);
  };
  world.putOnTopOfTrunk = (project, stream, verified) => {
    putWhole.push(stream);
    return putOnTopOfTrunk(project, stream, verified);
  };
  world.integrate = (...order) => {
    putWhole.push(order[1]);
    return integrate(...order);
  };
  return { putOn, putWhole };
}

export async function leaveStreamsInLine(asked: WhatIsInLine = {}): Promise<ShopToPut> {
  const { streams = THREE, urgent, changeSharedFile = [], areUnheldGatesAway = false, ...parts } = asked;
  const store: WorkStore = new MemoryStore();
  const [world, checks, clock] = [new FakeWorld(), new ChecksWithTrunkReadApart(), handClock()];
  const records = new FakeRecords();
  const project = parts.project ?? PROJECT_CHECKED_ONCE_WHOLE;
  const startBoros = (ids: string) =>
    testApplication({ ...parts, project, store, world, checks, records, clock, ids: sequentialIds(ids) });
  const app = startBoros("before");
  const oneAtTime = { ...app, policy: letEnterTogether(1, app.policy) };
  const answer = world.onRun;
  world.onRun = (request) => {
    const { stream, path } = request.workspace;
    if (changeSharedFile.includes(stream)) world.memory.write(path, SHARED_FILE, `of ${stream}\n`);
    return answer(request);
  };
  const { onIntegrate, putOwnCommitsOnTopOf, onGate } = world;
  noteIntegrationsThatFail(app);
  world.onGate = (gate, ...given) => {
    if (areUnheldGatesAway && gate.name === "sandbox") throw new Error("The disk was away.");
    return onGate(gate, ...given);
  };
  for (const id of streams) await plan(oneAtTime, id, oneStep);
  if (urgent !== undefined) await sayUrgency(app, urgent, true);
  await runUntilIdle(oneAtTime);
  Object.assign(world, { onIntegrate, putOwnCommitsOnTopOf, onGate });
  const letPauseEnd = () => clock.advance(LONGER_THAN_ANY_PAUSE_MS);
  const goOn = async (boros = app) => {
    letPauseEnd();
    await runUntilIdle(boros);
  };
  return { app, checks, records, startBoros, letPauseEnd, goOn, ...watchOrdersToTrunk(world) };
}

export type ShopWithTrunkHeld = ShopToPut & { readonly letTrunkMove: () => void };

export async function letStreamsEnterTogether(asked: WhatIsInLine = {}): Promise<ShopWithTrunkHeld> {
  const policy = letEnterTogether(MOST_ENTERING_TOGETHER, asked.policy);
  const shop = await leaveStreamsInLine({ ...asked, policy });
  await keepByHand(shop.app, {});
  const { world } = shop.app;
  const { moveTrunkToLastOfBatch } = world;
  world.moveTrunkToLastOfBatch = async () => {
    throw new Error("The remote did not take the commit.");
  };
  return { ...shop, letTrunkMove: () => Object.assign(world, { moveTrunkToLastOfBatch }) };
}

export function keepTrunkFromBeingRead({ world }: TestApplication): () => void {
  const { trunkHead } = world;
  world.trunkHead = async () => {
    throw new Error("The remote did not answer.");
  };
  return () => {
    world.trunkHead = trunkHead;
  };
}

export async function readStanding(app: TestApplication) {
  const known = await readKnown(app);
  if (known === undefined) throw new Error("No batch is kept.");
  return { ...known.batch, standing: known.batch.standing.map(({ stream }) => stream) };
}

export function readFilesOf({ world }: TestApplication, stream: StreamId): string[] {
  const { memory } = world;
  const files = memory.repository.filesOf(memory.headOf(stream));
  return [...files.keys()].filter((path) => path.startsWith("src/stream-")).toSorted();
}

export const filesOfStreams = (...streams: readonly StreamId[]) =>
  streams.map((stream) => `src/${stream}.ts`).toSorted();

export function countRoundsOf({ world }: TestApplication, stream: StreamId): number {
  return world.rounds.filter(({ workspace }) => workspace.stream === stream).length;
}

const REFUSED: FakeGate = { kind: "refused", printed: "src/stream-2.ts:1: it does not add up" };

export function refuseRoundsOfSecond({ world }: TestApplication, rounds: number): void {
  let left = rounds;
  world.onGate = (_, __, { workspace }) => {
    if (workspace.stream !== second || left === 0) return { kind: "passed" };
    left -= 1;
    return REFUSED;
  };
}
