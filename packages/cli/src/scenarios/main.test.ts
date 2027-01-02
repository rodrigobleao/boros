import {
  giveOrderToDrain,
  giveOrderToGoOn,
  giveOrderToPause,
  quotasOf,
  reportOn,
  streamOf,
  summaryOver,
  tellWhatIssuesCameTo,
} from "@boros/application";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { backup, rehearse, restore } from "../backups/backup.ts";
import type { OutputsOfCommandLine } from "../commands/command-line.ts";
import { overview, submit, tell, workUntilToldToStop } from "../commands/commands.ts";
import { CLOCK, compose, listTroublesKeptIn, withPartsOfServing } from "../commands/compose.ts";
import { doctor } from "../commands/doctor.ts";
import { chooseTrunkFollowedWhileServing } from "../commands/followed-project.ts";
import { initiate } from "../commands/init.ts";
import { sayKeptCommit } from "../commands/orders.ts";
import { listLinesOfProjectStatus } from "../commands/status.ts";
import { makeDataFolder } from "../installation/folders.ts";
import { loadSettings } from "../installation/settings.ts";
import { stopAll, waitForSignalToStop } from "../installation/stop.ts";
import { addToken, loadAccess, serve } from "../service/serve.ts";
import { service, thisMachine } from "../service/service.ts";
import { commitOf } from "../updates/commit.ts";
import { putRuntimeBack } from "../updates/put-back.ts";

const handed = vi.hoisted((): { all: unknown[][] } => ({ all: [] }));
vi.mock("../commands/command-line.ts", () => ({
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
  await import("../main.ts");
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
        commitOf,
        compose,
        doctor,
        giveOrderToDrain,
        giveOrderToGoOn,
        giveOrderToPause,
        initiate,
        listTroublesKeptIn,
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
        status: listLinesOfProjectStatus,
        stopAll,
        streamOf,
        submit,
        summaryOver,
        tell,
        tellWhatIssuesCameTo,
        thisMachine,
        waitForSignalToStop,
        withPartsOfServing,
        workUntilToldToStop,
      },
    ],
  ]);
});
