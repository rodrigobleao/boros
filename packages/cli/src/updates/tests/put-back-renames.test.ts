import { existsSync } from "node:fs";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_OK } from "../../constants.ts";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import { openUpdateBench, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";

const NOW = InstantSchema.parse(1_000);
const AT_WORK = { pid: 4_000_001, startedAt: "earlier" };
const WHY = "The folder is held.";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: (pid: number) => Promise.resolve(pid === AT_WORK.pid ? AT_WORK.startedAt : undefined),
}));

const renames = vi.hoisted((): { made: number; failing: readonly number[]; afterLast: () => void } => ({
  made: 0,
  failing: [],
  afterLast: () => {},
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      renames.made += 1;
      if (renames.failing.includes(renames.made)) throw new Error(WHY);
      fs.renameSync(from, to);
      if (renames.made === 2) renames.afterLast();
    },
  };
});

let bench: UpdateBench;
let putBacks: PutBackBench;
beforeEach(async () => {
  bench = await openUpdateBench();
  putBacks = preparePutBackIn(bench);
});
afterEach(() => {
  vi.restoreAllMocks();
  renames.failing = [];
  renames.afterLast = () => {};
  bench.remove();
});

function signalsSentTo(kill: { mock: { calls: unknown[][] } }, holder: typeof AT_WORK): unknown[][] {
  return kill.mock.calls.filter(([pid]) => pid === holder.pid);
}

describe("a put-back whose rename fails", () => {
  it.each<[string, number]>([
    ["the version to give up cannot be set aside", 1],
    ["the previous version cannot be moved into its place", 2],
  ])(
    "leaves both versions where they were, ends no boros and works when asked again, when %s",
    async (_what, nth) => {
      const { running, runtime } = bench;
      const taken = await putBacks.moveRuntime("new\n");
      const versions = putBacks.bothVersions();
      putBacks.writeLockOf(AT_WORK);
      const kill = vi.spyOn(process, "kill");
      renames.made = 0;
      renames.failing = [nth];

      await expect(putBacks.putBack()).rejects.toThrow(
        new Error(`nothing was put back: ${WHY}; once that is mended, put-back can be asked again`),
      );

      expect(putBacks.bothVersions()).toEqual(versions);
      expect(existsSync(putBacks.discarded)).toBe(false);
      expect(signalsSentTo(kill, AT_WORK)).toEqual([]);
      expect(putBacks.said).toEqual([]);
      const records = [
        { kind: "runtimeMoved", left: running, taken, at: NOW },
        { kind: "updateRefused", running, tried: taken, stage: "putBack", said: "", at: NOW },
      ];
      expect(await bench.records()).toEqual(records);

      putBacks.writeLockOf({ ...AT_WORK, pid: 4_000_002 });
      expect(await putBacks.putBack()).toBe(EXIT_OK);

      expect(commitOf(runtime.folder)).toBe(running);
      expect(commitOf(putBacks.discarded)).toBe(taken);
      expect(await bench.records()).toEqual(records);
    },
  );
});

it("a put-back that can neither go on nor be undone says in which folder the version to give up is", async () => {
  const { runtime } = bench;
  const taken = await putBacks.moveRuntime("new\n");
  renames.made = 0;
  renames.failing = [2, 3];

  await expect(putBacks.putBack()).rejects.toThrow(
    new Error(
      `${runtime.folder} was moved to ${putBacks.discarded} and could not be put back, so rename it by hand: ${WHY}; then ${WHY}`,
    ),
  );

  expect(commitOf(putBacks.discarded)).toBe(taken);
  expect(existsSync(runtime.folder)).toBe(false);
  expect(putBacks.said).toEqual([]);
});

it("leaves alone a boros that starts right after the renames, when none worked before them", async () => {
  await putBacks.moveRuntime("new\n");
  const kill = vi.spyOn(process, "kill");
  renames.made = 0;
  renames.afterLast = () => putBacks.writeLockOf(AT_WORK);

  expect(await putBacks.putBack()).toBe(EXIT_OK);

  expect(renames.made).toBe(2);
  expect(signalsSentTo(kill, AT_WORK)).toEqual([]);
});
