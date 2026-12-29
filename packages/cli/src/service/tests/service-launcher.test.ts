import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UPDATE_TRIAL_FILE } from "../../constants.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { FLAGS_OF_SERVE, type LauncherBench, openLauncherBench } from "../../testing/launcher-bench.ts";
import { commandLineOfVersionIn } from "../../updates/runtime-folders.ts";
import { RUNTIME_OF_THIS_BOROS } from "../../updates/self-updates.ts";

const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

const ENDS_WHEN_TOLD = `
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { console.log("told", signal); process.exit(7); });
  setInterval(() => {}, 1000);
  console.log("at work");`;

let bench: LauncherBench;
beforeEach(() => {
  bench = openLauncherBench();
});
afterEach(() => bench.remove());

function lineOfServeIn(folder: string): string {
  return `${JSON.stringify([`${folder}: boros.mjs`, NODE_FLAGS, ["serve", ...FLAGS_OF_SERVE]])}\n`;
}

function lineOfJudgeIn(folder: string): string {
  return `${JSON.stringify([`${folder}: boros-on-trial.mjs`, NODE_FLAGS, [bench.runtime, ...FLAGS_OF_SERVE]])}\n`;
}

async function startUntilEnd(): Promise<{ exitCode: number | string; output: string; errorOutput: string }> {
  const { ended, printed } = bench.start();
  return { exitCode: await ended, ...printed };
}

describe("the launcher of the service, with no version on trial", () => {
  it("serves the version of the runtime folder with the flags it is given, and ends with its exit code", async () => {
    bench.writeVersion(bench.runtime, { serve: "process.exitCode = 5;" });
    bench.writeVersion(bench.previous, { judge: "" });

    expect(await startUntilEnd()).toEqual({
      exitCode: 5,
      output: lineOfServeIn(bench.runtime),
      errorOutput: "",
    });
    expect(existsSync(bench.previous)).toBe(true);
    expect(readdirSync(bench.dataDir)).toEqual(["service-launcher.mts"]);
  });

  it("runs in a data folder under a package whose modules are CommonJS", async () => {
    writeFileSync(join(bench.root, "package.json"), JSON.stringify({ type: "commonjs" }));
    bench.writeVersion(bench.runtime);

    expect(await startUntilEnd()).toEqual({
      exitCode: 0,
      output: lineOfServeIn(bench.runtime),
      errorOutput: "",
    });
  });

  it("ends with the exit code that a shell gives when a signal ended the version", async () => {
    bench.writeVersion(bench.runtime, { serve: 'process.kill(process.pid, "SIGKILL");' });

    expect(await startUntilEnd()).toMatchObject({ exitCode: 137, errorOutput: "" });
  });

  it.each(["SIGTERM", "SIGINT"] as const)(
    "hands %s to the version, and ends with its exit code",
    async (signal) => {
      bench.writeVersion(bench.runtime, { serve: ENDS_WHEN_TOLD });
      const { program, printed, ended } = bench.start();
      await waitOnTheClockUntil(() => printed.output.endsWith("at work\n"));

      program.kill(signal);

      expect(await ended).toBe(7);
      expect(printed).toEqual({
        output: `${lineOfServeIn(bench.runtime)}at work\ntold ${signal}\n`,
        errorOutput: "",
      });
    },
  );
});

describe("the launcher of the service, with a version on trial", () => {
  beforeEach(() => bench.openTrial());

  it("starts the judge of the previous version, and ends with its exit code once it wrote in the trial", async () => {
    bench.writeVersion(bench.runtime, { judge: "" });
    const writes = `writeFileSync(${JSON.stringify(bench.trialFile)}, "a start more"); process.exitCode = 4;`;
    bench.writeVersion(bench.previous, { judge: writes });

    expect(await startUntilEnd()).toEqual({
      exitCode: 4,
      output: lineOfJudgeIn(bench.previous),
      errorOutput: "",
    });
    expect(readFileSync(bench.trialFile, "utf8")).toBe("a start more");
    expect(existsSync(bench.previous)).toBe(true);
  });

  it("starts the judge of the runtime folder when there is no previous version, and ends with it once it closed the trial", async () => {
    const closes = `rmSync(${JSON.stringify(bench.trialFile)}); process.exitCode = 3;`;
    bench.writeVersion(bench.runtime, { judge: closes });

    expect(await startUntilEnd()).toEqual({
      exitCode: 3,
      output: lineOfJudgeIn(bench.runtime),
      errorOutput: "",
    });
  });

  it("serves by itself after a judge that left the trial as it was, and says so once", async () => {
    bench.writeVersion(bench.runtime, { serve: "process.exitCode = 5;" });
    bench.writeVersion(bench.previous, { judge: "process.exitCode = 6;" });
    const judge = join(bench.previous, "packages/cli/bin/boros-on-trial.mjs");

    expect(await startUntilEnd()).toEqual({
      exitCode: 5,
      output: `${lineOfJudgeIn(bench.previous)}${lineOfServeIn(bench.runtime)}`,
      errorOutput: `boros: the version in ${bench.runtime} is served without a trial from now on, and nothing goes back by itself: the judge, ${judge}, ended with exit code 6 and left the trial as it was\n`,
    });
    expect(existsSync(bench.trialFile)).toBe(false);
    expect(await startUntilEnd()).toEqual({
      exitCode: 5,
      output: lineOfServeIn(bench.runtime),
      errorOutput: "",
    });
  });

  it("serves by itself when the previous version has no judge", async () => {
    bench.writeVersion(bench.runtime);
    bench.writeVersion(bench.previous);

    const { exitCode, output, errorOutput } = await startUntilEnd();

    expect({ exitCode, output }).toEqual({ exitCode: 0, output: lineOfServeIn(bench.runtime) });
    expect(errorOutput).toContain("ended with exit code 1 and left the trial as it was\n");
    expect(existsSync(bench.trialFile)).toBe(false);
  });

  it("names the previous version that is missing when the judge of the runtime folder cannot work either", async () => {
    bench.writeVersion(bench.runtime, { judge: "process.exitCode = 6;" });
    const judge = join(bench.runtime, "packages/cli/bin/boros-on-trial.mjs");

    expect(await startUntilEnd()).toEqual({
      exitCode: 0,
      output: `${lineOfJudgeIn(bench.runtime)}${lineOfServeIn(bench.runtime)}`,
      errorOutput: `boros: the version in ${bench.runtime} is served without a trial from now on, and nothing goes back by itself: the previous version, ${bench.previous}, is missing, and the judge, ${judge}, ended with exit code 6 and left the trial as it was\n`,
    });
  });

  it("serves by itself, and takes the trial away, when the trial is nothing that can be read", async () => {
    rmSync(bench.trialFile);
    mkdirSync(join(bench.trialFile, "a folder"), { recursive: true });
    bench.writeVersion(bench.runtime);
    bench.writeVersion(bench.previous, { judge: "" });

    expect(await startUntilEnd()).toMatchObject({
      exitCode: 0,
      output: `${lineOfJudgeIn(bench.previous)}${lineOfServeIn(bench.runtime)}`,
    });
    expect(existsSync(bench.trialFile)).toBe(false);
  });

  it("leaves the trial to the next start when a signal ended the judge", async () => {
    bench.writeVersion(bench.runtime);
    bench.writeVersion(bench.previous, { judge: 'process.kill(process.pid, "SIGKILL");' });

    expect(await startUntilEnd()).toEqual({
      exitCode: 137,
      output: lineOfJudgeIn(bench.previous),
      errorOutput: "",
    });
    expect(existsSync(bench.trialFile)).toBe(true);
  });

  it.each(["SIGTERM", "SIGINT"] as const)(
    "hands %s to the judge, and serves nothing after it",
    async (signal) => {
      bench.writeVersion(bench.runtime);
      bench.writeVersion(bench.previous, { judge: ENDS_WHEN_TOLD });
      const { program, printed, ended } = bench.start();
      await waitOnTheClockUntil(() => printed.output.endsWith("at work\n"));

      program.kill(signal);

      expect(await ended).toBe(7);
      expect(printed).toEqual({
        output: `${lineOfJudgeIn(bench.previous)}at work\ntold ${signal}\n`,
        errorOutput: "",
      });
      expect(existsSync(bench.trialFile)).toBe(true);
    },
  );
});

describe("the launcher of the service, with no runtime folder", () => {
  it.each([
    ["with no trial", false],
    ["with a trial, whose judge is then the one in the runtime folder", true],
  ])("puts the previous version in its place and says so, %s", async (_when, isOnTrial) => {
    const closes = `rmSync(${JSON.stringify(bench.trialFile)});`;
    bench.writeVersion(bench.previous, { judge: closes });
    if (isOnTrial) bench.openTrial();
    const lineOfPrevious = isOnTrial ? lineOfJudgeIn : lineOfServeIn;

    expect(await startUntilEnd()).toEqual({
      exitCode: 0,
      output: lineOfPrevious(bench.runtime).replace(`${bench.runtime}:`, `${bench.previous}:`),
      errorOutput: `boros: ${bench.runtime} was not there, as when boros is killed between two renames, so the previous version, ${bench.previous}, was put in its place\n`,
    });
    expect(existsSync(bench.runtime)).toBe(true);
    expect(existsSync(bench.previous)).toBe(false);
  });

  it("fails as node does when the previous version is not there either", async () => {
    const { exitCode, output, errorOutput } = await startUntilEnd();

    expect({ exitCode, output }).toEqual({ exitCode: 1, output: "" });
    expect(errorOutput).toContain(join(bench.runtime, "packages/cli/bin/boros.mjs"));
    expect(errorOutput).not.toContain("rename");
  });
});

describe("the names that the launcher repeats, since it can import nothing of boros", () => {
  it("are the ones of the trial, of the command line and of the judge", () => {
    expect(UPDATE_TRIAL_FILE).toBe("update-trial.json");
    expect(commandLineOfVersionIn("/boros")).toBe("/boros/packages/cli/bin/boros.mjs");
    expect(existsSync(commandLineOfVersionIn(RUNTIME_OF_THIS_BOROS.folder))).toBe(true);
    expect(existsSync(join(RUNTIME_OF_THIS_BOROS.folder, "packages/cli/bin/boros-on-trial.mjs"))).toBe(true);
  });
});
