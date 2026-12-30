import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { killGroup, reapJob, runCommand, startOf } from "@boros/jobs";
import {
  pidWrittenIn,
  startStubbornNodeScript,
  startStubbornShellScript,
  waitUntilGone,
} from "@boros/jobs/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sandboxFor } from "../sandbox.ts";
import { runnerOfHeldCommands } from "../testing/held-commands.ts";
import { pidOnceListedByLastArgument } from "../testing/listed-processes.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "../testing/sandbox-expected.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-processes-of-held-commands-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const workspace = join(home, "workspace");
mkdirSync(workspace, { recursive: true });
const wrap = sandboxFor(IsolationSchema.parse({}), home)({ repository: join(home, "shop.git") });
const runHeld = runnerOfHeldCommands(join(home, "jobs"), workspace);

const ENDED_WELL = { exitCode: 0, timedOut: false, tookMs: expect.any(Number) };

const probe = await waitForEndingOfProbe(runHeld(wrap, [process.execPath, "-e", "process.exit(0)"]));
const available = requireSandboxWhereExpected(process.platform, process.env, probe);

describe.skipIf(!available)("the marks of the job that a held command is", () => {
  beforeEach(() => {
    vi.stubEnv("BOROS_JOB_MARKS", "11aa-outer");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { gives: "no variable of that name", environment: {} },
    { gives: "another value for it", environment: { BOROS_JOB_MARKS: "of-the-project" } },
    { gives: "an empty value for it", environment: { BOROS_JOB_MARKS: "" } },
  ])("reach it when the project gives its gates $gives", async ({ environment }) => {
    const printsMarks = "process.stdout.write(process.env.BOROS_JOB_MARKS ?? 'none')";
    const { dir, result, output } = await runHeld(wrap, [process.execPath, "-e", printsMarks], environment);
    expect(result).toEqual(ENDED_WELL);
    const mark: unknown = JSON.parse(readFileSync(join(dir, "spawned"), "utf8"));
    expect(output).toBe(`11aa-outer,${mark}`);
  });
});

describe.skipIf(!available)("a process that a held command started", () => {
  const startedByTest: { dirs: string[]; groups: number[] } = { dirs: [], groups: [] };
  afterEach(async () => {
    for (const group of startedByTest.groups.splice(0)) killGroup(group);
    for (const dir of startedByTest.dirs.splice(0)) await reapJob(dir);
  });

  const endsOnceThereIs = (file: string) =>
    `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(file)})) process.exit(0); }, 20);`;

  it.each([
    { kind: "a Node program", name: "node", startStubborn: startStubbornNodeScript },
    { kind: "a script of /bin/sh", name: "sh", startStubborn: startStubbornShellScript },
  ])(
    "is gone once the job ended, though it has a group of its own and ignores the signal to end: $kind",
    async ({ name, startStubborn }) => {
      const dir = join(home, "jobs", name);
      const pidFile = join(workspace, `${name}.pid`);
      const go = join(workspace, `${name}.go`);
      const spec = {
        program: process.execPath,
        args: ["-e", startStubborn(pidFile) + endsOnceThereIs(go)],
        cwd: workspace,
        env: { PATH: process.env["PATH"] ?? "" },
        timeoutMs: 60_000,
      };
      startedByTest.dirs.push(dir);
      const ended = runCommand(dir, wrap(spec, dir), 50);
      await pidWrittenIn(pidFile);
      const stubborn = await pidOnceListedByLastArgument(dir, pidFile);
      startedByTest.groups.push(stubborn);
      process.kill(stubborn, "SIGTERM");
      expect(await startOf(stubborn)).toBeDefined();

      writeFileSync(go, "");

      expect(await ended).toEqual(ENDED_WELL);
      await waitUntilGone(stubborn);
    },
  );
});
