import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  ALIVE_FILE,
  COMMAND_FILE,
  ENDINGS_FILE,
  JOB_FILE,
  LOST_STARTS_FILE,
  NOTES_OF_START_FILE,
  OUTPUT_FILE,
  OWN_EXIT_FILE,
  PROCESSES_FILE,
  RESULT_FILE,
  SPAWNED_FILE,
} from "../constants.ts";
import { startJob, waitForJob } from "../control.ts";
import { nodeJob, runCommand } from "../exec.ts";

const root = mkdtempSync(join(tmpdir(), "boros-private-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const modeOf = (path: string) => statSync(path).mode & 0o777;

const modesIn = (folder: string) =>
  Object.fromEntries(readdirSync(folder).map((name) => [name, modeOf(join(folder, name))]));

describe("the folder of a job that ran a command", () => {
  it("holds only files that their owner alone can read, in folders that their owner alone can open", async () => {
    const stream = join(root, "command");
    const run = join(stream, "run");
    const list = JSON.stringify(join(run, PROCESSES_FILE));
    const endsOnceListed = `setInterval(() => { if (require("node:fs").existsSync(${list})) process.exit(0); }, 20)`;
    const args = ["-e", endsOnceListed];
    const spec = { program: process.execPath, args, cwd: root, env: {}, timeoutMs: 60_000 };
    expect(await runCommand(run, spec)).toMatchObject({ exitCode: 0, timedOut: false });

    expect(modesIn(run)).toEqual({
      [ALIVE_FILE]: 0o600,
      [COMMAND_FILE]: 0o600,
      [ENDINGS_FILE]: 0o600,
      [JOB_FILE]: 0o600,
      [NOTES_OF_START_FILE]: 0o600,
      [OUTPUT_FILE]: 0o600,
      [OWN_EXIT_FILE]: 0o600,
      [PROCESSES_FILE]: 0o600,
      [RESULT_FILE]: 0o600,
      [SPAWNED_FILE]: 0o600,
    });
    expect([stream, run].map(modeOf)).toEqual([0o700, 0o700]);
  });
});

describe("the folder of a job that exited without a result", () => {
  it("holds what the job said of its exit, and what is kept of the lost start, for its owner alone", async () => {
    const run = join(root, "exited");
    const dies = fileURLToPath(new URL("../testing/dies-without-result.ts", import.meta.url));
    await startJob(run, nodeJob(dies, [run, "exits"]));
    await waitForJob(run);
    const modes = modesIn(run);
    expect(modes).toMatchObject({ [OWN_EXIT_FILE]: 0o600, [LOST_STARTS_FILE]: 0o600 });
    expect(new Set(Object.values(modes))).toEqual(new Set([0o600]));
  });
});

describe("the folder of a job that was started where there was none", () => {
  it("is made, with the ones above it, for its owner only", async () => {
    const stream = join(root, "started");
    const run = join(stream, "run");
    const silent = fileURLToPath(new URL("../testing/silent.mjs", import.meta.url));
    await startJob(run, nodeJob(silent, []));

    expect([stream, run].map(modeOf)).toEqual([0o700, 0o700]);
    expect(modeOf(join(run, OUTPUT_FILE))).toBe(0o600);
    expect(modeOf(join(run, LOST_STARTS_FILE))).toBe(0o600);
  });
});
