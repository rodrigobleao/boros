import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { runMutationTool } from "../testing/mutation-tool.ts";
import { namesCode } from "../testing/shop.ts";
import { makeSmallChange, runShardWithAndWithoutParts, SPLIT_BY_HASH } from "../testing/small-change.ts";

vi.setConfig({ testTimeout: 60_000 });

const top = mkdtempSync(join(tmpdir(), "boros-cli-prepare-options-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const parts = join(top, "parts");

describe("the mutation tool asked for parts of a small change that it tries nothing of, outside any repository of git", () => {
  it("prepares nothing, says so, and passes with an empty list of outcomes", () => {
    const outcomes = join(top, "outcomes.json");
    const change = makeSmallChange(top, namesCode(1));
    const asked = ["--prepare", "1/2", "--prepared", parts, "--outcomes", outcomes];
    expect(runMutationTool([...change, ...asked])).toMatchObject({
      status: 0,
      printed:
        "Mutation: nothing is prepared in parts for a small change, one with fewer than 100 wrong changes or fewer than 100 test files to run: each shard prepares by itself.\n",
    });
    expect(existsSync(parts)).toBe(false);
    expect(readFileSync(outcomes, "utf8")).toBe("[]");
  });

  it.each([
    ["offers no wrong change", "export type Price = number;\n"],
    ["excuses its only line", `// unobservable: quiet: this one is shown to nobody\n${namesCode(1)}`],
  ])("names the split by hash when the change %s", (_, code) => {
    const { without, prepared } = runShardWithAndWithoutParts(makeSmallChange(top, code), "1/2", parts);
    expect(without.printed).toMatch(/^(?:Mutation|Lines that say)/);
    expect(prepared.printed).toBe(`${SPLIT_BY_HASH}${without.printed}`);
    expect([without.status, prepared.status]).toEqual([0, 0]);
  });
});

describe("the options of the mutation tool that prepare parts and use them", () => {
  it.each([
    [
      "--prepare without --prepared",
      ["--prepare", "1/2"],
      "--prepare needs a folder to write its part in: give --prepare <i>/<n> --prepared <folder>.",
    ],
    [
      "--prepare with --shard",
      ["--prepare", "1/2", "--shard", "1/2", "--prepared", parts],
      "--prepare tries no wrong change, so it does not go with --shard: give --prepare <i>/<n> --prepared <folder> to write a part, and --shard <i>/<n> --prepared <folder> in another call to use the parts.",
    ],
    [
      "--prepared with neither of the two",
      ["--prepared", parts],
      "--prepared names the folder of the prepared parts, and does nothing alone: give it with --prepare <i>/<n>, which writes a part there, with --shard <i>/<n>, which uses the parts there, or with --needed-of <n>, which leaves out what the verdicts kept there spare.",
    ],
    [
      "a part that is none",
      ["--prepare", "3/2", "--prepared", parts],
      "3/2 is not a part: give --prepare <i>/<n>, two whole numbers with i from 1 to n, as in --prepare 2/4.",
    ],
    [
      "a shard that is none",
      ["--shard", "0/2", "--prepared", parts],
      "0/2 is not a shard: give --shard <i>/<n>, two whole numbers with i from 1 to n, as in --shard 2/4.",
    ],
  ])("tell nothing, and say what to give, for %s", (_, asked, sentence) => {
    expect(runMutationTool(asked)).toEqual({
      status: 2,
      printed: `Mutation: nothing can be told. ${sentence}\n`,
      usage: "",
    });
  });

  it("are explained in what the tool says of how it is used", () => {
    const { status, usage } = runMutationTool([]);
    expect(status).toBe(2);
    expect(usage).toContain("\n                     [--prepare <i>/<n>] [--prepared <folder>]\n");
    expect(usage).toContain(`
--prepare i/n --prepared <folder> tries nothing. It runs part i of the test files on the code as it
is, to see which code each one runs, and writes what it saw in that folder, for the shards. Make as
many parts as there are shards, of the same change and with the same --most.

--shard i/n --prepared <folder> uses the n parts in that folder: it runs no test file on the code as
it is, and takes its wrong changes by the time their tests are expected to take. When a part is
missing, cut short, or made for another commit or another change, it says why in one line, uses none
of them, prepares by itself and takes its wrong changes as without --prepared.

A small change has fewer than 100 wrong changes to try, or fewer than 100 test files to run: --prepare says
so and writes nothing, and each shard prepares by itself.

With --prepared, a shard prints one line that names its split: "Split of the wrong changes: "
and the name of the joined preparation, or "hash". The shards count together only when all of
them name the same split.

With --prepared, a shard also keeps the verdict of each wrong change that a test noticed, in the
folder noticed inside that folder, unless mutation.json holds "keptVerdicts": false. Every call
with --prepared first takes the verdicts kept there whose wrong change, files, lock and settings are
what they were: these wrong changes count as noticed, and only the others are left to try. Hand every
call of one round the same kept verdicts, as they were before its first shard started.

One in 20 of the verdicts that could be taken, rounded up, is tried anyway, with what is left. When no
test notices such a wrong change, its shard says so: "A kept verdict differs: " and the place. It then
takes no kept verdict and tries all that the round had taken. When that is more than 160, it ends with 2,
or with 1 when its own share is refused.
`);
  });
});
