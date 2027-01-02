import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENDED_BADLY, useCommandLineBench } from "../../testing/command-line-bench.ts";
import { refusedAsUsage } from "../../testing/hold-back-bench.ts";

const benchOfTest = useCommandLineBench();

describe("words that the command line does not take", () => {
  it.each(["pause", "go"])("refuses a word after %s, and opens no installation", async (command) => {
    const bench = benchOfTest();
    expect(await bench.carryOut([command, "books", ...bench.ofShop])).toEqual(
      refusedAsUsage(`"books": ${command} takes no word after it`),
    );
    expect(bench.calls).toEqual([]);
  });

  it.each(["submit", "run", "status", "stop", "cancel", "serve", "doctor", "token", "restore"])(
    "refuses --all with %s, and does nothing",
    async (command) => {
      const bench = benchOfTest();
      expect(await bench.carryOut([command, "--all", ...bench.ofShop])).toEqual(
        refusedAsUsage(`--all: ${command} does not take it, and only drain, pause and go do`),
      );
      expect(bench.calls).toEqual([]);
    },
  );

  it("says how boros is used when --all comes with no command", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["--all", ...bench.ofShop]);
    expect(done).toMatchObject({
      code: 2,
      errorOutputOfProcess: expect.stringContaining("usage: boros <command>"),
    });
  });

  it.each(["drain", "pause", "go"])("%s needs a project, also with --all", async (command) => {
    const bench = benchOfTest();
    const done = await bench.carryOut([command, "--all", "--data", bench.dataDir]);
    expect(done).toMatchObject({
      code: 2,
      errorOutputOfProcess: expect.stringContaining("usage: boros <command>"),
    });
    expect(bench.calls).toEqual([]);
  });
});

it.each(["drain", "pause", "go"])(
  "%s refuses a data folder that holds no database, and makes none",
  async (command) => {
    const bench = benchOfTest();
    const nowhere = join(bench.folder, "nowhere");
    const before = readdirSync(bench.folder);
    for (const more of [[], ["--all"]]) {
      const words = [command, ...more, "--project", bench.shop, "--data", nowhere];
      expect(await bench.carryOut(words)).toEqual({
        ...ENDED_BADLY,
        errorOutput: `boros: ${nowhere} holds no boros database; name the folder of the installation with --data <folder>\n`,
      });
    }
    expect(bench.calls).toEqual([]);
    expect(existsSync(nowhere)).toBe(false);
    expect(readdirSync(bench.folder)).toEqual(before);
  },
);
