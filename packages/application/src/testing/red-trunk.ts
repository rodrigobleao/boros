import {
  type CommitId,
  type GateOutcome,
  type Policy,
  PolicySchema,
  type StreamEvent,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { type HandClock, handClock } from "./clocks.ts";
import { DONE } from "./endings.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { historyOf, oneStep, plan } from "./requests.ts";

export const [books, maps, prices, mending] = [
  StreamIdSchema.parse("books"),
  StreamIdSchema.parse("maps"),
  StreamIdSchema.parse("prices"),
  StreamIdSchema.parse("mend-the-build"),
];

export const BUILD = "build.txt";
export const BROKEN = "broken\n";
const MENDED = "mended\n";
export const WHAT_VERIFY_PRINTS = "The check verify refused the work:\nbuild.txt:1 the build does not start";

export function refusalBy(gate: string, detail = `The check ${gate} refused the work.`): GateOutcome {
  return { kind: "failed", gate, detail };
}

export class ForgeThatRepeatsItself extends ChecksWithTrunkReadApart {
  beforeAnswer: (commit: CommitId) => Promise<void> | void = () => {};
  private readonly answers = new Map<CommitId, GateOutcome>();

  override async judge(project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    await this.beforeAnswer(commit);
    const outcome = await super.judge(project, commit);
    const first = this.answers.get(commit) ?? outcome;
    this.answers.set(commit, first);
    return first;
  }
}

export function policyWith(written: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    maxConcurrentStreams: 1,
    gates: { rerunsOnFailure: 0 },
    ...written,
  });
}

export function shopWhoseTrunkBreaks({ policy = policyWith(), clock = handClock() } = {}) {
  const world = new FakeWorld();
  const checks = new ForgeThatRepeatsItself();
  const { memory } = world;
  checks.onChecks = (commit) =>
    memory.repository.filesOf(commit).get(BUILD) === BROKEN
      ? refusalBy("verify", WHAT_VERIFY_PRINTS)
      : { kind: "passed" };
  world.onRun = ({ workspace: { stream, path } }) => {
    if (stream === mending) memory.write(path, BUILD, MENDED);
    return DONE;
  };
  return { world, checks, policy, clock, project: PROJECT_CHECKED_ONCE_WHOLE, store: new MemoryStore() };
}

export function breakTrunk({ memory }: FakeWorld): void {
  if (memory.trunkFile(BUILD) === undefined) memory.repository.land(BUILD, BROKEN);
}

export type ShopWithClock = { readonly app: TestApplication; readonly clock: HandClock };

export function openShop(parts = shopWhoseTrunkBreaks()) {
  return { ...parts, app: testApplication(parts) };
}

export async function askForWork(app: TestApplication, ...streams: StreamId[]): Promise<void> {
  for (const stream of streams) await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

export async function workAfter({ app, clock }: ShopWithClock, ms: number): Promise<void> {
  clock.advance(ms);
  await runUntilIdle(app);
}

export async function refusalsOf(app: TestApplication, stream: StreamId): Promise<StreamEvent[]> {
  const events = (await historyOf(app, stream)).map(({ body }) => body);
  return events.filter(({ type }) => type === "GatesFailed" || type === "GatesAskedAgain");
}

export async function countRefusals(app: TestApplication, ...streams: StreamId[]): Promise<number[]> {
  const counts: number[] = [];
  for (const stream of streams) counts.push((await refusalsOf(app, stream)).length);
  return counts;
}

export function countRunsOf({ world }: TestApplication, stream: StreamId): number {
  return world.requests.filter((request) => request.workspace.stream === stream).length;
}

export function trunksAsked({ world }: Pick<TestApplication, "world">): number {
  return new Set(world.trunkOffers.commits).size;
}
