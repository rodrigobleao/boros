import type { RunRequest } from "../agent/run-contract.ts";
import { DONE, type FakeEnding } from "./endings.ts";
import { FakeWorld, type TestApplication } from "./fakes.ts";
import { runsOfSteps } from "./newer-trunk.ts";

export const HALF_DONE = "src/half-done.ts";

export type WayToLose = "killed" | "ended_by_boros";

export type StartOfTest = {
  readonly start: number;
  readonly losesIt: (...ways: readonly WayToLose[]) => never;
  readonly write: (file: string, content: string) => void;
  readonly request: RunRequest;
};

const ENDINGS = {
  killed: { kind: "signal", signal: "SIGKILL" },
  ended_by_boros: { kind: "ended_by_boros" },
} as const;

export function worldWhoseStarts(
  act: (start: StartOfTest) => FakeEnding | undefined,
  world = new FakeWorld(),
): { readonly world: FakeWorld; readonly foundHalfDone: (string | undefined)[] } {
  const foundHalfDone: (string | undefined)[] = [];
  world.onRun = (request) => {
    const { path } = request.workspace;
    const write = (file: string, content: string) => world.memory.write(path, file, content);
    const start = foundHalfDone.push(world.memory.read(path, HALF_DONE));
    const losesIt = (...ways: readonly WayToLose[]): never => {
      write(HALF_DONE, `left by start ${start}\n`);
      for (const way of ways)
        world.processesLeft.loseStart({ kind: "run", ref: request.run }, { ending: ENDINGS[way] });
      throw new Error("The run ended without a report.");
    };
    return act({ start, losesIt, write, request }) ?? DONE;
  };
  return { world, foundHalfDone };
}

export function losesStarts(lost: readonly number[], way: WayToLose = "killed") {
  return worldWhoseStarts(({ start, losesIt }) => (lost.includes(start) ? losesIt(way) : undefined));
}

export function openingsOfRuns(app: Pick<TestApplication, "world">): string[] {
  return runsOfSteps(app).map(({ brief }) => brief.opening);
}

export function followUpsOfRuns(app: Pick<TestApplication, "world">): (string | undefined)[] {
  return runsOfSteps(app).map(({ brief }) => brief.followUp);
}
