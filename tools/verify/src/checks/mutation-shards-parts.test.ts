import { afterAll, describe, expect, it } from "vitest";
import {
  type FilesOfTest,
  folderHolding,
  isDownloadOfArtifacts,
  partFilesOf,
  removeFoldersOfScripts,
  runStepInFolder,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "./testing/mutation-shards.ts";

const [DECIDE = {}] = STEPS_THAT_LOOK_FOR_PARTS;

afterAll(removeFoldersOfScripts);

function decideInShardTwo(files: FilesOfTest, { needed = 4, pausesTaken = "" } = {}) {
  const taken = pausesTaken === "" ? {} : { PAUSES_TAKEN: pausesTaken };
  const { complaints: _complaints, ...decided } = runStepInFolder(DECIDE, folderHolding(files), {
    variables: { SHARD: "2", NEEDED_SHARDS: String(needed), ...taken },
  });
  return decided;
}

describe("the decision of a shard to look for the parts", () => {
  it.each([2, 4, 16])("is to stop when all parts of the %i needed shards are there", (needed) => {
    const parts = Array.from({ length: needed }, (_, place) => place + 1);

    expect(
      decideInShardTwo(
        { ...partFilesOf(needed, "own-part", 2), ...partFilesOf(needed, "parts", ...parts) },
        { needed },
      ),
    ).toEqual({
      status: 0,
      said: [`All the ${needed} parts are here.`],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
    });
  });

  it.each([
    ["is missing", {}],
    ["was cut short", { "parts/part-3-of-4.json": '{"index":3,"count":4,"tests":[' }],
    ["is empty", { "parts/part-3-of-4.json": "" }],
    ["is of another number of parts", partFilesOf(5, "parts", 3)],
  ])("is to wait and look again when one part %s", (_, third) => {
    const files = { ...partFilesOf(4, "own-part", 2), ...partFilesOf(4, "parts", 1, 2, 4), ...third };

    expect(decideInShardTwo(files, { pausesTaken: "2" })).toEqual({
      status: 0,
      said: ["These of the 4 parts are not here: 3. The next look is in 40 s."],
      variables: { LOOK_FOR_PARTS: "yes", PAUSES_TAKEN: "3" },
      pauses: [40],
    });
  });

  it("is to look for none when the shard wrote none, as for a small change", () => {
    expect(
      decideInShardTwo({ ...partFilesOf(4, "own-part", 1), ...partFilesOf(4, "parts", 1, 3, 4) }),
    ).toEqual({
      status: 0,
      said: ["This shard wrote no part, so it looks for none."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
    });
  });

  it("is to look at once, then after pauses that grow for about ten minutes, and to stop at the last look", () => {
    const files = { ...partFilesOf(4, "own-part", 2), ...partFilesOf(4, "parts", 2) };
    const looks = STEPS_THAT_LOOK_FOR_PARTS.filter(isDownloadOfArtifacts);
    const pauses: number[] = [];
    let pausesTaken: string | undefined;
    for (const _ of looks) {
      const decided = decideInShardTwo(files, { pausesTaken });
      expect(decided.variables["LOOK_FOR_PARTS"]).toBe("yes");
      pauses.push(...decided.pauses);
      pausesTaken = decided.variables["PAUSES_TAKEN"];
    }

    expect(pauses).toEqual([0, 20, 40, 60, 80, 100, 120, 140]);
    expect(decideInShardTwo(files, { pausesTaken })).toEqual({
      status: 0,
      said: ["The time to look is over, and these of the 4 parts are not here: 1 3 4."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
    });
  });
});
