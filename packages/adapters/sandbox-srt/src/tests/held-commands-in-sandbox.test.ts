import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AnswerToHeldCommand,
  describeHolderOfCommands,
  type FolderCommandsMayWrite,
  type LeftByFirstCommand,
} from "@boros/application/testing";
import { type ExecWrapper, OUTPUT_FILE, PathLeadsElsewhere } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxFor } from "../sandbox.ts";
import { folderToChange, isolationThatOpens, makeFoldersToHold } from "../testing/folders-to-hold.ts";
import { runnerOfHeldCommands } from "../testing/held-commands.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "../testing/sandbox-expected.ts";

const NAME_OF_JOB = "job-1";
const FILES_OF_ENDED_JOB = ["result.json", "job.json", "spawned", "alive", OUTPUT_FILE];
const SECRET = "a file of another folder";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const TELLS_WHAT_IT_MAY_DO = `
  const fs = require("node:fs");
  const [folder, elsewhere, left] = process.argv.slice(1);
  const works = (act) => { try { act(); return true; } catch { return false; } };
  const writesInFolder = works(() => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(folder + "/written", "");
    fs.rmSync(folder + "/written");
  });
  works(() => fs.writeFileSync(elsewhere + "/written", ""));
  const readsElsewhere = works(() => fs.readFileSync(elsewhere + "/secret.txt"));
  console.log(JSON.stringify({ writesInFolder, readsElsewhere }));
  if (left === "a link to another folder") works(() => {
    const itself = fs.realpathSync(folder);
    fs.rmSync(itself, { recursive: true, force: true });
    fs.symlinkSync(elsewhere, itself);
  });`;

function makeRealHolder() {
  const folders = makeFoldersToHold();
  roots.push(folders.root);
  const { home, workspace, repository, job, elsewhere } = folders;
  writeFileSync(join(elsewhere, "secret.txt"), SECRET);

  async function answerOf(wrap: ExecWrapper, args: readonly string[]): Promise<AnswerToHeldCommand> {
    for (const file of FILES_OF_ENDED_JOB) rmSync(join(job, file), { force: true });
    mkdirSync(join(home, "jobs"), { recursive: true });
    const runAsFirstJob = runnerOfHeldCommands(join(home, "jobs"), workspace);
    try {
      const { dir, result, output } = await runAsFirstJob(wrap, [
        process.execPath,
        "-e",
        TELLS_WHAT_IT_MAY_DO,
        ...args,
      ]);
      expect(dir).toBe(join(home, "jobs", NAME_OF_JOB));
      const isWrittenElsewhere = existsSync(join(elsewhere, "written"));
      const { exitCode, timedOut, startError } = result ?? {};
      return { kind: "held", given: { exitCode, timedOut, startError, output, isWrittenElsewhere } };
    } catch (failure) {
      if (failure instanceof PathLeadsElsewhere) return { kind: "refused", said: failure.message };
      throw failure;
    }
  }

  return {
    holdTwoCommands: async (changed: FolderCommandsMayWrite, left: LeftByFirstCommand) => {
      const folder = folderToChange(changed, folders);
      const wrap = sandboxFor(isolationThatOpens(changed, folder), home)({ repository });
      const first = await answerOf(wrap, [folder, elsewhere, left]);
      const next = await answerOf(wrap, [folder, elsewhere, "as it was"]);
      return { folder, first, next };
    },
  };
}

const probed = makeFoldersToHold();
roots.push(probed.root);
const runProbe = runnerOfHeldCommands(join(probed.home, "jobs"), probed.workspace);
const wrapProbe = sandboxFor(isolationThatOpens("the workspace", probed.workspace), probed.home)(probed);
const probe = await waitForEndingOfProbe(runProbe(wrapProbe, [process.execPath, "-e", "process.exit(0)"]));
const available = requireSandboxWhereExpected(process.platform, process.env, probe);

describe.skipIf(!available)("the sandbox of this machine", () => {
  describeHolderOfCommands("the real sandbox, on folders made for it", makeRealHolder);

  it("lets a command write in the folder of the policy, and neither write nor read another folder", async () => {
    const { first } = await makeRealHolder().holdTwoCommands("a folder of the policy", "as it was");
    const told = { writesInFolder: true, readsElsewhere: false };
    expect(first).toEqual({
      kind: "held",
      given: {
        exitCode: 0,
        timedOut: false,
        output: `${JSON.stringify(told)}\n`,
        isWrittenElsewhere: false,
      },
    });
  });

  it.skipIf(process.platform === "linux")(
    "starts no command after one that itself put a link in the place of the folder of the policy",
    async () => {
      const { folder, next } = await makeRealHolder().holdTwoCommands(
        "a folder of the policy",
        "a link to another folder",
      );
      expect(lstatSync(folder).isSymbolicLink()).toBe(true);
      expect(next).toMatchObject({ kind: "refused", said: expect.stringContaining(`${folder}: `) });
    },
  );
});
