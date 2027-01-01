import type { GateOutcome } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_AFTER_EVERY_STEP } from "./checked-projects.ts";
import { FakeWorld, type TestApplication, testApplication } from "./fakes.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { SHORT_MENDS_LET_IN } from "./owed-rounds.ts";
import { historyOf, stream } from "./requests.ts";
import {
  isRoundOfWrongChanges,
  type LeaveFiles,
  leaveFilesAfterRuns,
  leaveTestsAlone,
  nameWrongChangesIn,
  PROJECT_WITH_SHORT_MENDS,
} from "./short-mends.ts";
import { RecordedTroubles } from "./troubles.ts";

const AFTER_EVERY_STEP = nameWrongChangesIn(PROJECT_CHECKED_AFTER_EVERY_STEP);
export const ABOUT_MEND = `the short mend of the stream ${stream}`;

export const wentWhole = (kind: string) => ({ kind: "whole", why: { kind } });

export const TEST_THAT_WAS_THERE = "src/kept.test.ts";
const LINES_OF_TEST_THAT_WAS_THERE = "expects one\nexpects two\n";

export const REFUSED_OVER_THE_PRICE: GateOutcome = {
  kind: "failed",
  gate: "mutation",
  detail: "1 went unnoticed.",
  certain: true,
  unnoticedChanges: {
    kind: "lines",
    lines: [{ path: "src/stream-1.ts", line: 3, wrong: "`round();` left out" }],
  },
};

export type MendTried = {
  readonly leaves?: LeaveFiles;
  readonly ends?: FakeGate;
  readonly refusalWhenOwed?: GateOutcome;
  readonly mendingRuns?: readonly number[];
};

export function worldWhereMend({
  leaves = leaveTestsAlone,
  ends = { kind: "passed" },
  refusalWhenOwed,
  mendingRuns = [2],
}: MendTried = {}) {
  const world = new FakeWorld();
  const checks = new ChecksWithTrunkReadApart();
  const { repository } = world.memory;
  const wrongChangesSeen: Readonly<Record<string, string>>[] = [];
  repository.land(TEST_THAT_WAS_THERE, LINES_OF_TEST_THAT_WAS_THERE);
  leaveFilesAfterRuns(
    world,
    ({ purpose, attempt }) => purpose === "implement" && mendingRuns.includes(attempt),
    leaves,
  );
  world.onGate = (_gate, seen, request) => {
    if (!isRoundOfWrongChanges(request)) return { kind: "passed" };
    wrongChangesSeen.push(seen);
    return ends;
  };
  const refusals = [REFUSED_OVER_THE_PRICE, ...(refusalWhenOwed ? [refusalWhenOwed] : [])];
  checks.onChecks = (commit) => {
    world.log.push("remote");
    return refusals[[...new Set(checks.judged)].indexOf(commit)] ?? { kind: "passed" };
  };
  return { world, checks, wrongChangesSeen };
}

export function waysOfMendsIn(history: readonly StoredEvent[]) {
  return history.flatMap(({ body }) => (body.type === "MendWent" ? [body.way] : []));
}

export function shopWhereMend(tried: MendTried = {}, more: Parameters<typeof testApplication>[0] = {}) {
  const outside = worldWhereMend(tried);
  const troubles = new RecordedTroubles();
  const app = testApplication({
    ...outside,
    troubles,
    project: PROJECT_WITH_SHORT_MENDS,
    policy: SHORT_MENDS_LET_IN,
    ...more,
  });
  return { ...outside, troubles, app };
}

export function shopAskedAfterEveryStep(tried: MendTried = {}) {
  const shop = shopWhereMend(tried, { project: AFTER_EVERY_STEP });
  const { world, checks } = shop;
  checks.onChecks = () => {
    if (checks.judged.length === 1) world.memory.repository.land("notes.txt", "from elsewhere\n");
    return checks.judged.length === 2 ? REFUSED_OVER_THE_PRICE : { kind: "passed" };
  };
  return shop;
}

export async function kindsSinceMend(app: TestApplication): Promise<string[]> {
  const kinds = (await historyOf(app, stream)).map(({ body }) => body.type);
  return kinds.slice(kinds.lastIndexOf("RunSucceeded") + 1);
}

export function logSinceMend({ world }: TestApplication): string[] {
  return world.log.slice(world.log.findLastIndex((line) => line.startsWith("run ")) + 1);
}

export const roundsOfWrongChanges = ({ world }: TestApplication) =>
  world.rounds.filter(isRoundOfWrongChanges);
