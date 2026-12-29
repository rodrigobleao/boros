import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { leaveOutTimeOfRound } from "../testing/mutation-tool.ts";
import { namesCode } from "../testing/shop.ts";
import { makeSmallChange, runShardWithAndWithoutParts, SPLIT_BY_HASH } from "../testing/small-change.ts";

vi.setConfig({ testTimeout: 180_000 });

const top = mkdtempSync(join(tmpdir(), "boros-prepared-small-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const parts = join(top, "parts");

describe("the mutation tool asked for parts of a small change, outside any repository of git", () => {
  it("names the split by hash in every shard, one that holds no wrong change too, and does all else as without parts", () => {
    const change = makeSmallChange(top, namesCode(1));
    const shards = ["1/2", "2/2"].map((shard) => runShardWithAndWithoutParts(change, shard, parts));
    for (const { without, prepared } of shards) {
      expect(leaveOutTimeOfRound(prepared.printed)).toBe(
        `${SPLIT_BY_HASH}${leaveOutTimeOfRound(without.printed)}`,
      );
      expect([without.status, prepared.status]).toEqual([0, 0]);
    }
    const holdingNone = shards.filter(({ prepared }) => prepared.printed.includes(" holds none of the 1 "));
    expect(holdingNone).toHaveLength(1);
  });
});
