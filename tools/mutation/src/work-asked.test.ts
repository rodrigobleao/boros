import { describe, expect, it } from "vitest";
import { workAskedByOptions } from "./work-asked.ts";

describe("the work that the options ask for", () => {
  it.each([
    ["all wrong changes, with no option", {}, { kind: "try", shard: undefined }],
    [
      "those of a shard, with --shard alone",
      { shard: "2/4" },
      { kind: "try", shard: { index: 2, count: 4 } },
    ],
    [
      "those of a shard by the prepared parts, with --shard and --prepared",
      { shard: "2/4", prepared: "parts" },
      { kind: "try with prepared parts", shard: { index: 2, count: 4 }, folder: "parts" },
    ],
    [
      "a part of the preparation, with --prepare and --prepared",
      { prepare: "3/4", prepared: "parts" },
      { kind: "prepare a part", part: { index: 3, count: 4 }, folder: "parts" },
    ],
  ])("is %s", (_, options, asked) => {
    expect(workAskedByOptions(options)).toEqual(asked);
  });

  it.each([
    [
      "--prepare with --shard",
      { prepare: "1/4", shard: "1/4", prepared: "parts" },
      "--prepare tries no wrong change, so it does not go with --shard: give --prepare <i>/<n> --prepared <folder> to write a part, and --shard <i>/<n> --prepared <folder> in another call to use the parts.",
    ],
    [
      "--prepare without --prepared",
      { prepare: "1/4" },
      "--prepare needs a folder to write its part in: give --prepare <i>/<n> --prepared <folder>.",
    ],
    [
      "--prepared alone",
      { prepared: "parts" },
      "--prepared names the folder of the prepared parts, and does nothing alone: give it with --prepare <i>/<n>, which writes a part there, or with --shard <i>/<n>, which uses the parts there.",
    ],
  ])("is none for %s, and the refusal says how to ask", (_, options, refusal) => {
    expect(() => workAskedByOptions(options)).toThrow(new Error(refusal));
  });
});
