import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SEED_GIVEN } from "../../testing/found.ts";
import { addingAll, makeBare, namesCode, namesTest, PRICE, PRICE_TEST } from "../../testing/shop.ts";

vi.setConfig({ testTimeout: 180_000 });

const CLI = fileURLToPath(new URL("../../cli.ts", import.meta.url));

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-shard-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let projects = 0;

function namesProject(count: number): { root: string; patch: string } {
  const root = join(folder, `names-${++projects}`);
  makeBare(root, { [PRICE]: namesCode(count), [PRICE_TEST]: namesTest(count) });
  const patch = join(folder, `names-${projects}.patch`);
  writeFileSync(patch, addingAll(PRICE, namesCode(count)));
  return { root, patch };
}

function mutation(args: readonly string[]) {
  const { BOROS_PATCH: _, ...env } = process.env;
  const ended = spawnSync(process.execPath, [CLI, ...args, "--copies", "1"], { env, encoding: "utf8" });
  return { status: ended.status, printed: ended.stdout };
}

function shardsOf(project: { root: string; patch: string }, more: readonly string[] = []) {
  return [1, 2].map((index) =>
    mutation(["--root", project.root, "--patch", project.patch, "--shard", `${index}/2`, ...more]),
  );
}

describe("the mutation tool asked for one shard of a change", () => {
  it("tries only the wrong changes of that shard, says so, and every one is tried in one of the shards", () => {
    const shards = shardsOf(namesProject(6));
    const counts = shards.map(({ printed }) => {
      const first = printed.split("\n")[0] ?? "";
      expect(first).toMatch(
        /^Mutation: shard [12] of 2: \d of the 6 wrong changes to try, in 1 files\. The verdict comes last, at the end of what is printed: until then nothing is judged\.$/,
      );
      return Number(/: (\d) of the 6/.exec(first)?.[1]);
    });
    expect(shards[0]?.printed.startsWith("Mutation: shard 1 of 2: ")).toBe(true);
    expect(shards[1]?.printed.startsWith("Mutation: shard 2 of 2: ")).toBe(true);
    expect(counts[0] ?? 0).toBeGreaterThan(0);
    expect(counts[1] ?? 0).toBeGreaterThan(0);
    expect((counts[0] ?? 0) + (counts[1] ?? 0)).toBe(6);
    for (const [index, { status, printed }] of shards.entries()) {
      expect(printed.trimEnd().split("\n").slice(-2)).toEqual([
        `Mutation: ${counts[index]} wrong changes were made to the lines of this change, one at a time, and a test noticed every one.`,
        SEED_GIVEN,
      ]);
      expect(status).toBe(0);
    }
  });

  it("passes a shard that holds none of the wrong changes, saying that the other shards try them", () => {
    const shards = shardsOf(namesProject(1));
    const empty = shards.find(({ printed }) => printed.includes("holds none"));
    expect(empty?.printed).toMatch(
      /^Mutation: shard [12] of 2 holds none of the 1 wrong changes to try: the other shards try them\.\n$/,
    );
    expect(empty?.status).toBe(0);
    expect(shards.filter(({ status }) => status === 0)).toHaveLength(2);
  });

  it("counts --most over the whole change, and refuses a change too large for it in every shard", () => {
    const shards = shardsOf(namesProject(3), ["--most", "1"]);
    expect(shards.map(({ status }) => status)).toEqual([1, 1]);
    const empty = shards.find(({ printed }) => printed.includes("holds none"));
    const trying = shards.find(({ printed }) => !printed.includes("holds none"));
    expect(empty?.printed).toMatch(
      /^Mutation: shard [12] of 2 holds none of the 1 wrong changes to try: the other shards try them\. The work is refused all the same, for what is wrong with the whole change: those shards say what\.\n$/,
    );
    expect(trying?.printed).toMatch(
      /^Mutation: shard [12] of 2: 1 of the 1 wrong changes to try, in 1 files\. The verdict comes last, at the end of what is printed: until then nothing is judged\.\n/,
    );
    expect(trying?.printed).toContain(
      "The work is refused: 2 wrong changes that the change offers were not tried, and none may be.",
    );
  });

  it("tells nothing of a change when the shard it is asked for is not one", () => {
    const { root, patch } = namesProject(1);
    expect(mutation(["--root", root, "--patch", patch, "--shard", "3/2"])).toEqual({
      status: 2,
      printed:
        "Mutation: nothing can be told. 3/2 is not a shard: give --shard <i>/<n>, two whole numbers with i from 1 to n, as in --shard 2/4.\n",
    });
  });

  it("is explained in what the tool says of how it is used", () => {
    const { BOROS_PATCH: _, ...env } = process.env;
    const ended = spawnSync(process.execPath, [CLI], { env, encoding: "utf8" });
    expect(ended.stderr).toContain("[--copies <n>]\n                     [--shard <i>/<n>]\n");
    expect(ended.stderr).toContain(
      "--shard i/n splits the wrong changes into n parts, the same way on every machine, and tries only\npart i: the change passes when every part passes. --most counts over the whole change, so a change\ntoo large for it is refused in every part.\n",
    );
  });
});
