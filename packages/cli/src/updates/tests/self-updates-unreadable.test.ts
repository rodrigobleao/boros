import { existsSync, readFileSync } from "node:fs";
import { type CommitId, InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openUpdateBench, putFileAt, type UpdateBench } from "../../testing/update-bench.ts";

let bench: UpdateBench;
beforeEach(async () => {
  bench = await openUpdateBench();
});
afterEach(() => bench.remove());

async function recordUnreadableRefusalOf(tried: CommitId): Promise<void> {
  const said = "longer than a record may say ".repeat(1_000);
  const at = InstantSchema.parse(1);
  const { running, store } = bench;
  await store.transaction((tx) =>
    tx.recordInstallation({ kind: "updateRefused", running, tried, stage: "install", said, at }),
  );
  expect(await bench.records()).toEqual([]);
}

describe("a commit that was refused in a record that this boros cannot read", () => {
  it("is not tried at any look, a copy that was left is deleted, and each look says so", async () => {
    const tried = await bench.commitToTrunk("new\n");
    await recordUnreadableRefusalOf(tried);
    putFileAt(bench.copy, "left.txt", "left");
    const why = new Error(
      `The commit ${tried} of the trunk main of the project shop was refused before, in a record that this boros cannot read: it is not tried again, and the summary does not show it.`,
    );

    await expect(bench.look()).rejects.toThrow(why);
    await expect(bench.look()).rejects.toThrow(why);

    expect(bench.callsOfPrograms()).toEqual([]);
    expect(existsSync(bench.copy)).toBe(false);
  });

  it("does not keep a newer commit from being prepared", async () => {
    await recordUnreadableRefusalOf(await bench.commitToTrunk("new\n"));
    const newer = await bench.commitToTrunk("newer\n");

    await bench.look();

    expect(readFileSync(bench.mark, "utf8")).toBe(newer);
  });
});
