import { describe, expect, it } from "vitest";
import { workAskedByOptions } from "../work-asked.ts";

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
    [
      "how many of the started shards are needed, with --needed-of",
      { "needed-of": "16" },
      { kind: "count the needed shards", startedShards: 16 },
    ],
    [
      "how many shards what the kept verdicts leave needs, with --needed-of and --prepared",
      { "needed-of": "16", prepared: "parts" },
      { kind: "count the needed shards", startedShards: 16 },
    ],
    ["the named wrong changes, with --again", { again: true }, { kind: "try again" }],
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
      "--prepared names the folder of the prepared parts, and does nothing alone: give it with --prepare <i>/<n>, which writes a part there, with --shard <i>/<n>, which uses the parts there, or with --needed-of <n>, which leaves out what the verdicts kept there spare.",
    ],
  ])("is none for %s, and the refusal says how to ask", (_, options, refusal) => {
    expect(() => workAskedByOptions(options)).toThrow(new Error(refusal));
  });

  it.each([
    ["--shard", { shard: "1/4" }],
    ["--prepare", { prepare: "1/4" }],
    ["--shard and --prepared", { shard: "1/4", prepared: "parts" }],
    ["--prepare and --prepared", { prepare: "1/4", prepared: "parts" }],
  ])("is none for --needed-of with %s, and the refusal says how to ask", (_, options) => {
    expect(() => workAskedByOptions({ ...options, "needed-of": "4" })).toThrow(
      new Error(
        "--needed-of only says how many shards the change needs, so it does not go with --shard or --prepare: give --needed-of <n>, alone or with --prepared <folder>, and then --shard <i>/<needed> or --prepare <i>/<needed> in other calls, with the number that it says.",
      ),
    );
  });

  it.each([
    ["--since", { since: "main" }],
    ["--patch", { patch: "change.patch" }],
    ["--shard", { shard: "1/4" }],
    ["--prepare", { prepare: "1/4" }],
    ["--prepared", { prepared: "parts" }],
    ["--needed-of", { "needed-of": "4" }],
    ["--patch, --shard", { patch: "change.patch", shard: "1/4" }],
  ])("is none for --again with %s, and the refusal names them", (others, options) => {
    expect(() => workAskedByOptions({ ...options, again: true })).toThrow(
      new Error(
        `--again tries only the wrong changes that the variable BOROS_WRONG_CHANGES names, so it does not go with ${others}.`,
      ),
    );
  });
});
