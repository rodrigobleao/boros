import { quotasOf, reportOn, streamOf, summaryOver } from "@boros/application";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { backup, rehearse, restore } from "./backup.ts";
import type { OutputsOfCommandLine } from "./command-line.ts";
import { overview, status, submit, tell, work } from "./commands.ts";
import { CLOCK, compose, withPartsOfServing } from "./compose.ts";
import { doctor } from "./doctor.ts";
import { makeDataFolder } from "./folders.ts";
import { chooseTrunkFollowedWhileServing } from "./followed-project.ts";
import { initiate } from "./init.ts";
import { sayKeptCommit } from "./orders.ts";
import { putRuntimeBack } from "./put-back.ts";
import { addToken, loadAccess, serve } from "./serve.ts";
import { service, thisMachine } from "./service.ts";
import { loadSettings } from "./settings.ts";
import { stopAll, waitForSignalToStop } from "./stop.ts";

const handed = vi.hoisted((): { all: unknown[][] } => ({ all: [] }));
vi.mock("./command-line.ts", () => ({
  carryOutCommandLine: async (words: readonly string[], outputs: OutputsOfCommandLine, parts: unknown) => {
    handed.all.push([words, parts]);
    outputs.writeOutput("a line of the output\n");
    outputs.writeErrorOutput("a line of the error output\n");
    return 7;
  },
}));

const wordsOfProcess = process.argv;
beforeEach(() => {
  process.argv = ["/bin/node", "/bin/boros", "history", "books", "--data", "data"];
});
afterEach(() => {
  process.argv = wordsOfProcess;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

it("gives the command line the words, the outputs and every part of this machine, and ends with its exit code", async () => {
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const errorOutput = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  await import("./main.ts");
  const code = process.exitCode;
  expect(output.mock.calls).toEqual([["a line of the output\n"]]);
  expect(errorOutput.mock.calls).toEqual([["a line of the error output\n"]]);
  expect(code).toBe(7);
  expect(handed.all).toStrictEqual([
    [
      ["history", "books", "--data", "data"],
      {
        addToken,
        backup,
        chooseTrunkFollowedWhileServing,
        clock: CLOCK,
        compose,
        doctor,
        initiate,
        loadAccess,
        loadSettings,
        makeDataFolder,
        overview,
        putRuntimeBack,
        quotasOf,
        rehearse,
        reportOn,
        restore,
        sayKeptCommit,
        serve,
        service,
        status,
        stopAll,
        streamOf,
        submit,
        summaryOver,
        tell,
        thisMachine,
        waitForSignalToStop,
        withPartsOfServing,
        work,
      },
    ],
  ]);
});
