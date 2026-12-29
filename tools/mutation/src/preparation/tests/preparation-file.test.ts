import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import type { Preparation } from "../../runs/outcome.ts";
import { readPreparationPart, writePreparationPart } from "../preparation-file.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-preparation-file-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const DIGEST_OF_NO_CHANGE = "8e13a48c43498730edd32a48e546ae81a45a685d24213ca717034ba022fcb88d";

const PASSING = {
  kind: "passing",
  file: "src/price.test.ts",
  inPackage: "",
  ms: 13,
  reached: { "src/odd:name.ts": [45], "src/price.ts": [-1, 0, 120] },
};

const FAILING = { kind: "failing", file: "src/broken.test.ts", inPackage: "", output: "it failed" };

const PART = {
  index: 2,
  count: 3,
  commit: COMMIT,
  change: DIGEST_OF_NO_CHANGE,
  tests: [PASSING, FAILING],
};

const PREPARATION: Preparation = [
  {
    kind: "passing",
    file: "src/price.test.ts",
    inPackage: "",
    ms: 12.6,
    reached: new Set(["src/price.ts:0", "src/odd:name.ts:45", "src/price.ts:120", "src/price.ts:-1"]),
  },
  { kind: "failing", file: "src/broken.test.ts", inPackage: "", output: "it failed" },
];

function pathOfFileHolding(name: string, text: string): string {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
}

describe("the file of one part of a preparation", () => {
  it("holds what it was made for, and of each test file its time in whole milliseconds and its scopes by source path, or its output", () => {
    const path = join(folder, "part.json");
    const change = { commit: CommitIdSchema.parse(COMMIT), patch: "", targets: [], tests: [] };
    writePreparationPart(path, change, { index: 2, count: 3 }, PREPARATION);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(PART);

    const [passing, failing] = PREPARATION;
    expect(readPreparationPart(path)).toEqual({
      kind: "read",
      part: { ...PART, tests: [{ ...passing, ms: 13 }, failing] },
    });
  });

  it("is written whole or not at all, with the folders above it, and leaves nothing beside it", () => {
    const inside = join(folder, "not", "there", "yet");
    const change = { commit: CommitIdSchema.parse(COMMIT), patch: "", targets: [], tests: [] };
    const write = () => writePreparationPart(join(inside, "part.json"), change, { index: 2, count: 3 }, []);
    write();
    write();
    expect(readPreparationPart(join(inside, "part.json")).kind).toBe("read");
    expect(readdirSync(inside)).toEqual(["part.json"]);

    rmSync(join(inside, "part.json"));
    mkdirSync(join(inside, "part.json"));
    expect(write).toThrow("EISDIR");
    expect(readdirSync(inside, { recursive: true })).toEqual(["part.json"]);
  });

  it("is refused when it is cut short, is no JSON or cannot be read", () => {
    const whole = JSON.stringify(PART);
    expect(readPreparationPart(pathOfFileHolding("whole.json", whole)).kind).toBe("read");
    const paths = [
      pathOfFileHolding("cut.json", whole.slice(0, -1)),
      pathOfFileHolding("empty.json", ""),
      pathOfFileHolding("words.json", "no part at all"),
      folder,
    ];
    for (const path of paths)
      expect(readPreparationPart(path)).toEqual({
        kind: "refused",
        reason: `The file ${path} could not be read as JSON, as when it was cut short.`,
      });
  });

  it.each([
    ["is a list", [PART]],
    ["has a key too many", { ...PART, more: 1 }],
    ["lacks a key", { ...PART, commit: undefined }],
    ["is a part before the first", { ...PART, index: 0 }],
    ["is a part after the last", { ...PART, index: 4 }],
    ["is a part that is no whole number", { ...PART, index: 1.5 }],
    ["is of a number of parts that is not whole", { ...PART, count: 3.5 }],
    ["names a commit that is none", { ...PART, commit: "main" }],
    ["names a change by no digest", { ...PART, change: "the change" }],
    ["has a test file that neither passes nor fails", { ...PART, tests: [{ ...PASSING, kind: "slow" }] }],
    ["has a passing test file with a key too many", { ...PART, tests: [{ ...PASSING, output: "" }] }],
    ["has a failing test file with a key too many", { ...PART, tests: [{ ...FAILING, ms: 1 }] }],
    ["has a time that is not whole", { ...PART, tests: [{ ...PASSING, ms: 1.5 }] }],
    ["has a time below zero", { ...PART, tests: [{ ...PASSING, ms: -1 }] }],
    ["has a scope before the module", { ...PART, tests: [{ ...PASSING, reached: { "src/x.ts": [-2] } }] }],
    ["has a scope that is not whole", { ...PART, tests: [{ ...PASSING, reached: { "src/x.ts": [0.5] } }] }],
    ["has scopes of no source path", { ...PART, tests: [{ ...PASSING, reached: ["src/x.ts:1"] }] }],
  ])("is refused when it %s", (_, held) => {
    const path = pathOfFileHolding("wrong.json", JSON.stringify(held));
    expect(readPreparationPart(path)).toEqual({
      kind: "refused",
      reason: `The file ${path} is JSON, but not a part of a preparation as this tool writes one.`,
    });
  });

  it("is taken with the first and the last part, a time of nothing and no scope at all", () => {
    const least = { ...PASSING, ms: 0, reached: {} };
    for (const index of [1, 3]) {
      const path = pathOfFileHolding("edge.json", JSON.stringify({ ...PART, index, tests: [least] }));
      expect(readPreparationPart(path)).toEqual({
        kind: "read",
        part: { ...PART, index, tests: [{ ...least, reached: new Set() }] },
      });
    }
  });
});
