import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_OK } from "../../constants.ts";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import { openUpdateBench, putFileAt, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";

const NOW = InstantSchema.parse(1_000);

let bench: UpdateBench;
let putBacks: PutBackBench;
beforeEach(async () => {
  bench = await openUpdateBench();
  putBacks = preparePutBackIn(bench);
});
afterEach(() => bench.remove());

function readTextIn(folder: string): string {
  return readFileSync(join(folder, "said.txt"), "utf8");
}

describe("put-back after a move of the runtime", () => {
  it("restores the commit that the move left, with its files, and sets the one given up aside", async () => {
    const { running, runtime } = bench;
    const before = bench.filesOfRuntime();
    const taken = await putBacks.moveRuntime("new\n");
    expect(readTextIn(runtime.folder)).toBe("new\n");

    expect(await putBacks.putBack()).toBe(EXIT_OK);

    expect(commitOf(runtime.folder)).toBe(running);
    expect(bench.filesOfRuntime()).toEqual(before);
    expect(existsSync(putBacks.previous)).toBe(false);
    expect(commitOf(putBacks.discarded)).toBe(taken);
    expect(readTextIn(putBacks.discarded)).toBe("new\n");
    expect(await bench.records()).toEqual([
      { kind: "runtimeMoved", left: running, taken, at: NOW },
      { kind: "updateRefused", running, tried: taken, stage: "putBack", said: "", at: NOW },
    ]);
  });

  it("says which commit runs, which was given up and what a boros started by hand needs", async () => {
    const taken = await putBacks.moveRuntime("new\n");

    await putBacks.putBack();

    expect(putBacks.said).toEqual([
      `commit ${bench.running.slice(0, 10)} runs from now on, in ${bench.runtime.folder}`,
      `commit ${taken.slice(0, 10)} was given up: it is not tried again, while a newer commit of the trunk is`,
      "the service starts boros again by itself: a boros that was started by hand has to be started again by hand",
    ]);
  });

  it("asks the doctor of the previous version first, in the folder it was asked in and with the flags of this installation", async () => {
    await putBacks.moveRuntime("new\n");
    const { root } = bench;

    await putBacks.putBack();

    expect(bench.callsOfPrograms().at(-1)).toBe(
      `node in ${realpathSync(process.cwd())}: <${putBacks.previous}/packages/cli/bin/boros.mjs> <doctor> <--json> ` +
        `<--data> <${root}/data> <--policy> <${root}/policy.yaml> <--project> <${root}/shop.json> <--listen> <127.0.0.1:8787>`,
    );
  });

  it("deletes the version that was set aside before, and not the one it gives up", async () => {
    const taken = await putBacks.moveRuntime("new\n");
    putFileAt(join(putBacks.discarded, "packages"), "left.txt", "older");

    await putBacks.putBack();

    expect(existsSync(join(putBacks.discarded, "packages"))).toBe(false);
    expect(commitOf(putBacks.discarded)).toBe(taken);
  });

  it("goes back from the last of several moves, to the commit that this one left", async () => {
    const first = await putBacks.moveRuntime("new\n");
    const second = await putBacks.moveRuntime("newer\n", first);

    await putBacks.putBack();

    expect(commitOf(bench.runtime.folder)).toBe(first);
    expect(commitOf(putBacks.discarded)).toBe(second);
    expect((await bench.records()).at(-1)).toMatchObject({ running: first, tried: second, stage: "putBack" });
  });
});

describe("a look at the trunk by the boros that was put back", () => {
  it("does not prepare the commit that was given up, and deletes its version", async () => {
    await putBacks.moveRuntime("new\n");
    await putBacks.putBack();
    const calls = bench.callsOfPrograms();

    await bench.look();

    expect(bench.callsOfPrograms()).toEqual(calls);
    expect(existsSync(bench.copy)).toBe(false);
    expect(existsSync(putBacks.discarded)).toBe(false);
    expect(bench.troubles.told.flatMap(({ wrong }) => wrong)).toEqual([]);
  });

  it("prepares a newer commit, whose taking can be given up in its turn", async () => {
    await putBacks.moveRuntime("new\n");
    await putBacks.putBack();

    const newer = await putBacks.moveRuntime("newer\n");

    expect(commitOf(bench.runtime.folder)).toBe(newer);
    expect(await putBacks.putBack()).toBe(EXIT_OK);
    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
    expect(commitOf(putBacks.discarded)).toBe(newer);
  });
});
