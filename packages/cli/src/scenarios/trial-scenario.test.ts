import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATABASE_FILE } from "../constants.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { NODE_FLAG_OF_SERVICE, type StartOfEntry, startEntryOnTrial } from "../testing/entry-on-trial.ts";
import { openTrialBench, SERVES_UNTIL_TOLD, type TrialBench } from "../testing/trial-bench.ts";

vi.setConfig({ testTimeout: 60_000 });

const LIMITS = { proveWithinMinutes: 1, maxEndsBeforeProof: 1 };
const FAILS = {
  serve:
    'console.log(JSON.stringify([process.execArgv, flags])); console.error("no such module"); process.exit(4);',
};

let bench: TrialBench;
let started: StartOfEntry[];
beforeEach(() => {
  started = [];
});
afterEach(async () => {
  for (const { program, ended } of started) {
    program.kill("SIGKILL");
    await ended;
  }
  bench.remove();
});

function start(...given: Parameters<typeof startEntryOnTrial>): StartOfEntry {
  const entry = startEntryOnTrial(...given);
  started.push(entry);
  return entry;
}

function shortOf(commit: string): string {
  return commit.slice(0, 10);
}

describe("the program that serves a version on trial", () => {
  it("serves with the flags it is given, and puts the previous version back when the starts keep failing", async () => {
    bench = await openTrialBench({ previous: { serve: SERVES_UNTIL_TOLD }, taken: FAILS }, LIMITS);
    const flags = ["--data", "data", "--listen", "127.0.0.1:8799"];
    const words = [`${relative(bench.root, bench.folder)}/`, ...flags];

    const first = start(bench, { words });
    expect(await first.ended).toBe(4);
    expect(JSON.parse(first.printed.output)).toEqual([[NODE_FLAG_OF_SERVICE], flags]);
    expect(first.printed.errorOutput).toBe("no such module\n");
    expect(bench.trial()).toMatchObject({
      timesStarted: 1,
      endOfLastStart: { how: "it ended with exit code 4", lastPrinted: expect.stringContaining("no such") },
    });

    const second = start(bench, { words });
    expect(await second.ended).toBe(4);
    expect(second.printed.errorOutput).toContain(
      `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and ${shortOf(bench.left)} runs again\nWhat was wrong with it:\n`,
    );
    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });

    const third = start(bench, { words });
    await waitOnTheClockUntil(() => third.printed.output === "serving\n");
    expect(third.printed.errorOutput).toBe("");
  });

  it.each(["SIGTERM", "SIGINT"] as const)(
    "hands %s to the version, and ends with its exit code and the start not counted",
    async (signal) => {
      bench = await openTrialBench({}, LIMITS);
      const entry = start(bench);
      await waitOnTheClockUntil(() => entry.printed.output === "serving\n");
      expect(bench.trial()).toMatchObject({ timesStarted: 1 });

      entry.program.kill(signal);

      expect(await entry.ended).toBe(0);
      expect(entry.printed).toEqual({ output: "serving\ntold to end\n", errorOutput: "" });
      expect(bench.trial()).toMatchObject({
        timesStarted: 0,
        endOfLastStart: { how: "it ended with exit code 0", lastPrinted: "serving\ntold to end" },
      });
    },
  );

  it("leaves the version that runs in place when the store is one of a newer boros, and tells both reasons", async () => {
    bench = await openTrialBench({ taken: FAILS }, { ...LIMITS, maxEndsBeforeProof: 0 });
    const database = new DatabaseSync(join(bench.dataDir, DATABASE_FILE));
    database.exec("PRAGMA user_version = 9999");
    database.close();
    const before = bench.commits();

    const entry = start(bench);

    expect(await entry.ended).toBe(4);
    expect(entry.printed.errorOutput).toMatch(
      /could not be put back: [^\n]*9999[^\n]*\nWhat was wrong with it:\n/,
    );
    expect(entry.printed.errorOutput).toContain("no such module");
    expect(entry.printed.errorOutput.endsWith("\n")).toBe(true);
    expect(bench.commits()).toEqual(before);
    expect(bench.trial()).toBeUndefined();
  });

  it.each([
    ["output", '["ignore", "inherit", "ignore"]'],
    ["error output", '["ignore", "ignore", "inherit"]'],
  ])("ends with a version that left a process holding its %s open", async (_what, stdio) => {
    const leaves = `
      const { spawn } = await import("node:child_process");
      const left = spawn("sleep", ["600"], { stdio: ${stdio}, detached: true });
      left.unref();
      writeFileSync("left", String(left.pid));`;
    bench = await openTrialBench({ taken: { serve: leaves } }, LIMITS);

    const entry = start(bench);

    try {
      expect(await entry.ended).toBe(0);
    } finally {
      process.kill(Number(readFileSync(join(bench.root, "left"), "utf8")), "SIGKILL");
    }
  });

  it.each([
    ["no folder", [], 2, "boros: name the folder of the version to serve, and then the flags of serve\n"],
    [
      "a flag in the place of the folder",
      ["--data", "data"],
      2,
      "boros: name the folder of the version to serve, and then the flags of serve\n",
    ],
    [
      "an address that is not of this machine",
      ["boros", "--listen", "0.0.0.0:80"],
      1,
      expect.stringMatching(/^boros: boros listens only on this machine, and 0\.0\.0\.0 is not it: .*\n$/),
    ],
  ])("starts nothing and says why when it is given %s", async (_what, words, exitCode, said) => {
    bench = await openTrialBench({}, LIMITS);

    const entry = start(bench, { words });

    expect(await entry.ended).toBe(exitCode);
    expect(entry.printed).toEqual({ output: "", errorOutput: said });
    expect(bench.trial()).toMatchObject({ timesStarted: 0 });
  });
});
