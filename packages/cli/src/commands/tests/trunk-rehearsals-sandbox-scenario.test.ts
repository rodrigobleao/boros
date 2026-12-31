import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GateSpecSchema, IsolationSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { sandboxWorks } from "@boros/sandbox-srt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTestProject, type TestInstallation } from "../../testing/installation.ts";
import {
  nodeCommand,
  PASSED,
  projectOfInstallationWith,
  READS_THE_REPOSITORY,
  rehearseInInstallation,
} from "../../testing/trunk-rehearsals.ts";
import { makeWorkspacesAndGates } from "../compose.ts";

vi.setConfig({ testTimeout: 120_000 });

const ON_LINUX = process.platform === "linux";

const WRITES_IN_ITS_TEMPORARY_FOLDER = `const { readFileSync, writeFileSync } = require("node:fs");
  const file = require("node:path").join(require("node:os").tmpdir(), "word.txt");
  writeFileSync(file, "written"); console.log(readFileSync(file, "utf8"));`;

const COULD_NOT_RUN = expect.objectContaining({
  project: "shop",
  status: "wrong",
  seen: expect.stringMatching(/^The gate "writes" could not run on the trunk: /),
});

const scratch = mkdtempSync(join(tmpdir(), "boros-probe-"));
const canSandbox = await sandboxWorks(scratch, IsolationSchema.parse({}));
rmSync(scratch, { recursive: true, force: true });

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

async function rehearseWithFolderOfJobsDenied(denial: "protectedPaths" | "deniedReadPaths") {
  const evidence = join(realpathSync(installed.folder), "data", "evidence");
  const gates = [nodeCommand("writes", WRITES_IN_ITS_TEMPORARY_FOLDER)];
  const project = projectOfInstallationWith(installed, { gates });
  return rehearseInInstallation(installed, [project], { [denial]: [evidence] });
}

describe.skipIf(!canSandbox)("a rehearsal whose gates are held in the sandbox", () => {
  it("passes when the gate reads the repository through git", async () => {
    const project = projectOfInstallationWith(installed, READS_THE_REPOSITORY);
    expect(await rehearseInInstallation(installed, [project], {})).toStrictEqual([PASSED]);
  });

  it("names a gate that could not run when the isolation keeps the commands from writing in the folder of the output of the jobs", async () => {
    expect(await rehearseWithFolderOfJobsDenied("protectedPaths")).toEqual([COULD_NOT_RUN]);
    expect(readdirSync(installed.dataDir)).toEqual(["known-places"]);
  });

  it.skipIf(ON_LINUX)(
    "names a gate that could not run when the isolation denies reading the folder of the output of the jobs",
    async () => {
      expect(await rehearseWithFolderOfJobsDenied("deniedReadPaths")).toEqual([COULD_NOT_RUN]);
      expect(readdirSync(installed.dataDir)).toEqual(["known-places"]);
    },
  );
});

const REPLACES_FOLDER_BY_LINK = `const fs = require("node:fs"); const [folder, elsewhere] = process.argv.slice(2);
  fs.rmSync(folder, { recursive: true }); fs.symlinkSync(elsewhere, folder);`;

describe.skipIf(!canSandbox || ON_LINUX)("the gates of two boros in a row, held in the sandbox", () => {
  it("are not started by the second once a gate of the first put a link in the place of a folder", async () => {
    const folder = realpathSync(installed.folder);
    const dataDir = join(folder, "data");
    const [store, elsewhere] = [join(folder, "store"), join(folder, "elsewhere")];
    const stream = StreamIdSchema.parse("stream-1");
    const path = join(dataDir, "workspaces", stream);
    for (const made of [store, elsewhere, path]) mkdirSync(made, { recursive: true });
    const isolationOfPolicy = IsolationSchema.parse({ writablePaths: [store] });

    const runGateOfNextBoros = (round: string, script: string) => {
      const { name, command } = nodeCommand("replaces", script);
      const { gates } = makeWorkspacesAndGates({ dataDir, projects: [installed.project], isolationOfPolicy });
      return gates.runRound({
        ref: { stream, id: EffectIdSchema.parse(round) },
        workspace: { stream, path },
        repository: installed.project.repository,
        gates: [GateSpecSchema.parse({ name, command: [...command, store, elsewhere] })],
        environment: {},
      });
    };

    expect(await runGateOfNextBoros("round-1", REPLACES_FOLDER_BY_LINK)).toMatchObject({ kind: "passed" });
    expect(lstatSync(store).isSymbolicLink()).toBe(true);
    expect(await runGateOfNextBoros("round-2", "0")).toMatchObject({
      kind: "could_not_run",
      detail: expect.stringContaining(`${store}: put the folder back at ${store}, or, if you moved it, `),
    });
  });
});
