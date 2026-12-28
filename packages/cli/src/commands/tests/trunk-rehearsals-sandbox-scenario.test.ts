import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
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
    expect(existsSync(installed.dataDir)).toBe(false);
  });

  it.skipIf(ON_LINUX)(
    "names a gate that could not run when the isolation denies reading the folder of the output of the jobs",
    async () => {
      expect(await rehearseWithFolderOfJobsDenied("deniedReadPaths")).toEqual([COULD_NOT_RUN]);
      expect(existsSync(installed.dataDir)).toBe(false);
    },
  );
});
