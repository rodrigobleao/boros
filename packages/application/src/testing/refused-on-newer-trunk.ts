import type { GateOutcome } from "@boros/kernel";
import { runUntilIdle } from "../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { DONE } from "./endings.ts";
import { FakeWorld, type TestApplication } from "./fakes.ts";
import { EVERY_CHANGE_IS_READ } from "./newer-trunk.ts";
import { historyOf, plan, stream, twoSteps } from "./requests.ts";

export const GREETING = "src/greeting.ts";
export const TEST_OF_GREETING = "src/greeting.test.ts";
export const PAGE = "src/page.ts";

export type TrunkDuringWork = "gains a test" | "changes the same line" | "stays";

const GREETING_AT_START = "hello\n";
const GREETING_OF_CHANGE = "good morning\n";
export const GREETING_OF_REPAIR = "good evening\n";
const GREETING_FROM_ELSEWHERE = "howdy\n";
const TEST_AT_ENTRY = `expects ${GREETING_AT_START}`;

export const REFUSED_BY_TEST = `${TEST_OF_GREETING}:1: expected hello, got what ${GREETING}:1 says`;
export const REFUSED_BY_TEXT = `${GREETING}:1: the greeting is too early`;

export function landOnce(world: FakeWorld, path: string, content: string): void {
  if (world.memory.trunkFile(path) !== content) world.memory.repository.land(path, content);
}

function moveTrunk(world: FakeWorld, how: TrunkDuringWork): void {
  if (how === "gains a test") landOnce(world, TEST_OF_GREETING, TEST_AT_ENTRY);
  if (how === "changes the same line") landOnce(world, GREETING, GREETING_FROM_ELSEWHERE);
}

function judgeGreeting(files: ReadonlyMap<string, string>): GateOutcome {
  const greeting = files.get(GREETING);
  const expected = files.get(TEST_OF_GREETING);
  const refusedFor = (detail: string): GateOutcome => ({ kind: "failed", gate: "mutation", detail });
  if (expected !== undefined && expected !== `expects ${greeting}`) return refusedFor(REFUSED_BY_TEST);
  if (expected === undefined && greeting === GREETING_OF_CHANGE) return refusedFor(REFUSED_BY_TEXT);
  return { kind: "passed" };
}

export type FolderAtStart = Readonly<Record<"greeting" | "test", string | undefined>>;

export function shopWhoseTrunk(how: TrunkDuringWork) {
  const world = new FakeWorld();
  const { memory } = world;
  memory.repository.land(GREETING, GREETING_AT_START);
  const foldersAtStart: FolderAtStart[] = [];
  world.onRun = ({ step, attempt, workspace: { path } }) => {
    const test = memory.read(path, TEST_OF_GREETING);
    foldersAtStart.push({ greeting: memory.read(path, GREETING), test });
    if (attempt > 1) {
      memory.write(path, GREETING, GREETING_OF_REPAIR);
      if (test !== undefined) memory.write(path, TEST_OF_GREETING, `expects ${GREETING_OF_REPAIR}`);
    } else if (step === 0) {
      memory.write(path, GREETING, GREETING_OF_CHANGE);
    } else {
      memory.write(path, PAGE, "the page\n");
      moveTrunk(world, how);
    }
    return DONE;
  };
  const checks = new ChecksWithTrunkReadApart();
  checks.onChecks = (commit) => judgeGreeting(memory.repository.filesOf(commit));
  return { world, checks, foldersAtStart };
}

export const PARTS_OF_SHOP = { project: PROJECT_CHECKED_ONCE_WHOLE, policy: EVERY_CHANGE_IS_READ };

export async function changeGreeting(app: TestApplication): Promise<void> {
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
}

export async function eventsOfStream(app: TestApplication) {
  return (await historyOf(app, stream)).map(({ body }) => body);
}
