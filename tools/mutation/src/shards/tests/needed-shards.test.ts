import { describe, expect, it } from "vitest";
import { MIN_SHARDS_NEEDED, WRONG_CHANGES_FOR_EACH_SHARD } from "../../constants.ts";
import { countNeededShards } from "../needed-shards.ts";

describe("the number of shards that a change needs", () => {
  it.each([
    [0, 2],
    [1, 2],
    [160, 2],
    [161, 3],
    [240, 3],
    [241, 4],
    [1_200, 15],
    [1_201, 16],
    [1_280, 16],
    [1_281, 16],
    [100_000, 16],
  ])("of %i wrong changes, with 16 started, is %i", (wrongChanges, needed) => {
    expect(countNeededShards({ wrongChanges, startedShards: 16 })).toBe(needed);
  });

  it.each([
    [0, 1, 1],
    [161, 1, 1],
    [161, 2, 2],
    [240, 3, 3],
    [241, 3, 3],
    [1_201, 4, 4],
    [100_000, 15, 15],
  ])("of %i wrong changes, with only %i started, is %i", (wrongChanges, startedShards, needed) => {
    expect(countNeededShards({ wrongChanges, startedShards })).toBe(needed);
  });

  it("grows by one for each 80 wrong changes, from 2", () => {
    expect([WRONG_CHANGES_FOR_EACH_SHARD, MIN_SHARDS_NEEDED]).toEqual([80, 2]);
  });
});
