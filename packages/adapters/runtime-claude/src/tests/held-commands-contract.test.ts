import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import {
  type AnswerToHeldCommand,
  describeHolderOfCommands,
  type HolderOfCommandsUnderTest,
} from "@boros/application/testing";
import { afterAll, describe, expect, it } from "vitest";
import { ClaudeRuntime } from "../claude-runtime.ts";
import {
  chooseFolderToChange,
  type FoldersOfTest,
  makeFoldersOfRun,
  replaceByLink,
  requestWithPlaces,
} from "../testing/folders-of-run.ts";
import { type CommandOfSession, sessionsWithCommands } from "../testing/sessions-with-commands.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type AnswerToRuns = (runs: readonly (readonly CommandOfSession[])[]) => Promise<AnswerToHeldCommand[]>;

function answerToRunsIn(
  folders: FoldersOfTest,
  writablePaths: readonly string[],
  access: "write" | "read",
): AnswerToRuns {
  const request = requestWithPlaces(folders, { writablePaths }, { access });
  return async (runs) => {
    const answers: AnswerToHeldCommand[] = [];
    for (const commands of runs) {
      const { startSession, sessions } = sessionsWithCommands(commands);
      const { ending } = await new ClaudeRuntime({ startSession }).start(request);
      for (const call of sessions.flatMap(({ calls }) => calls))
        if (call.kind === "carried_out") answers.push({ kind: "held", given: call.given });
      if (ending.kind === "postponed" && ending.unopened) answers.push({ kind: "refused", said: ending.why });
    }
    return answers;
  };
}

type RunsOfTwoCommands = (first: CommandOfSession) => readonly (readonly CommandOfSession[])[];

const inTwoRuns: RunsOfTwoCommands = (first) => [[first], [{}]];
const inOneSession: RunsOfTwoCommands = (first) => [[first, {}]];

function holderOfRuns(
  runsWith: RunsOfTwoCommands,
  access: "write" | "read" = "write",
): HolderOfCommandsUnderTest {
  const folders = makeFoldersOfRun();
  roots.push(folders.root);
  return {
    holdTwoCommands: async (changed, left) => {
      const folder = chooseFolderToChange(changed, folders);
      const answerTo = answerToRunsIn(
        folders,
        changed.startsWith("a folder of the policy") ? [folder] : [],
        access,
      );
      const itself = existsSync(folder) ? realpathSync(folder) : folder;
      const takesEffect = () =>
        left === "as it was"
          ? void mkdirSync(itself, { recursive: true })
          : replaceByLink(itself, folders.elsewhere);
      const [first, next, ...others] = await answerTo(runsWith({ takesEffect }));
      if (first === undefined || next === undefined || others.length > 0)
        throw new Error("Two commands were asked for, and two answers were not given.");
      return { folder, first, next };
    },
  };
}

describeHolderOfCommands("the runtime of Claude, in two runs", () => holderOfRuns(inTwoRuns));
describeHolderOfCommands("the runtime of Claude, in one session", () => holderOfRuns(inOneSession));
describeHolderOfCommands("a run of Claude that only reads, in one session", () =>
  holderOfRuns(inOneSession, "read"),
);

describe.each([
  ["run", inTwoRuns],
  ["command of the session", inOneSession],
] as const)("the runtime of Claude, asked for the next %s", (_next, runs) => {
  it.each([
    "a folder of the policy",
    "a folder of the policy named through a link of the system",
    "a folder of the policy that is not there yet",
    "the workspace",
  ] as const)("starts no command once %s is a link to another folder", async (changed) => {
    const { next } = await holderOfRuns(runs).holdTwoCommands(changed, "a link to another folder");
    expect(next.kind).toBe("refused");
  });
});
