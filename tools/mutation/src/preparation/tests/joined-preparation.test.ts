import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import type { Preparation, PreparedTest } from "../../runs/outcome.ts";
import {
  CART,
  CART_A,
  CART_A_FAILS_FOR_THE_TOP,
  CART_B,
  CHANGE,
  COMMIT,
  FIRST_WRONG_CHANGE,
  OTHER_COMMIT,
  preparedInPart,
  SECOND_WRONG_CHANGE,
  SOURCE,
  TESTS,
  TOP_TEST,
  WHOLE,
  writePart,
} from "../../testing/prepared-parts.ts";
import { joinPreparationParts } from "../joined-preparation.ts";
import type { ChangeToPrepare } from "../preparation-part.ts";

const top = mkdtempSync(join(tmpdir(), "boros-mutation-joined-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

function makeFolder(): string {
  return mkdtempSync(join(top, "folder-"));
}

function joinedNameOf(
  whole: Preparation,
  count: number,
  nameOfFile = (index: number) => `${index}.json`,
): string {
  const folder = makeFolder();
  for (let index = 1; index <= count; index += 1)
    writePart(folder, {
      index,
      count,
      name: nameOfFile(index),
      prepared: preparedInPart(index, count, whole),
    });
  const joined = joinPreparationParts(folder, CHANGE, count);
  if (joined.kind === "refused") throw new Error(joined.reason);
  return joined.name;
}

function changeTestAt(place: number, change: (test: PreparedTest) => PreparedTest): Preparation {
  return WHOLE.map((test, own) => (own === place ? change(test) : test));
}

describe("the parts of a preparation, joined", () => {
  it.each([1, 2, 3, 5, 7])(
    "are the whole one in its order, made in %i parts and found in any order and folder",
    (count) => {
      const folder = makeFolder();
      for (let index = 1; index <= count; index += 1)
        writePart(folder, { index, count, name: `download/${count - index}/part.json` });
      writeFileSync(join(folder, "output"), "what the machine printed");
      expect(joinPreparationParts(folder, CHANGE, count)).toEqual({
        kind: "joined",
        name: expect.stringMatching(/^[0-9a-f]{12}$/),
        preparation: WHOLE,
      });
    },
  );
});

describe("the name of a joined preparation", () => {
  it("is the same whatever the order in which the files are found and the scopes were reached", () => {
    const name = joinedNameOf(WHOLE, 3);
    expect(joinedNameOf(WHOLE, 3, (index) => `${9 - index}/part.json`)).toBe(name);
    const reachedBackwards = changeTestAt(1, (test) =>
      test.kind === "passing" ? { ...test, reached: new Set([...test.reached].reverse()) } : test,
    );
    expect(joinedNameOf(reachedBackwards, 3)).toBe(name);
  });

  it("is another for another time, reach, output, ending or number of parts", () => {
    const names = [
      joinedNameOf(WHOLE, 2),
      joinedNameOf(WHOLE, 3),
      joinedNameOf(
        changeTestAt(0, (test) => ({ ...test, ms: 41 })),
        3,
      ),
      joinedNameOf(
        changeTestAt(0, (test) => ({ ...test, reached: new Set([`${SOURCE}:45`]) })),
        3,
      ),
      joinedNameOf(
        changeTestAt(0, (test) => ({ ...test, reached: new Set(["packages/cart/src/other.ts:-1"]) })),
        3,
      ),
      joinedNameOf(
        changeTestAt(2, (test) => ({ ...test, output: "it failed otherwise" })),
        3,
      ),
      joinedNameOf(
        changeTestAt(2, ({ file, inPackage }) => ({
          kind: "passing",
          file,
          inPackage,
          ms: 1,
          reached: new Set(),
        })),
        3,
      ),
    ];
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("the joining is refused, saying why in one sentence,", () => {
  it("when the folder is absent or holds no part", () => {
    const empty = makeFolder();
    writeFileSync(join(empty, "output"), "what the machine printed");
    for (const folder of [join(top, "absent"), empty])
      expect(joinPreparationParts(folder, CHANGE, 2)).toEqual({
        kind: "refused",
        reason: `The folder ${folder} is not there or holds no part of a preparation (**/*.json).`,
      });
  });

  it("when a part is missing, naming each one that is", () => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 3 });
    writePart(folder, { index: 3, count: 3 });
    expect(joinPreparationParts(folder, CHANGE, 3)).toEqual({
      kind: "refused",
      reason: `The folder ${folder} lacks these of the 3 parts of the preparation: 2.`,
    });
    rmSync(join(folder, "1.json"));
    expect(joinPreparationParts(folder, CHANGE, 3)).toEqual({
      kind: "refused",
      reason: `The folder ${folder} lacks these of the 3 parts of the preparation: 1, 2.`,
    });
  });

  it("when a part is missing that has no test file, as when there are more parts than files", () => {
    const folder = makeFolder();
    for (let index = 1; index <= 5; index += 1) writePart(folder, { index, count: 6 });
    expect(joinPreparationParts(folder, CHANGE, 6)).toEqual({
      kind: "refused",
      reason: `The folder ${folder} lacks these of the 6 parts of the preparation: 6.`,
    });
  });

  it("when a file is cut short", () => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 2 });
    const path = writePart(folder, { index: 2, count: 2 });
    writeFileSync(path, readFileSync(path, "utf8").slice(0, -20));
    expect(joinPreparationParts(folder, CHANGE, 2)).toEqual({
      kind: "refused",
      reason: `The file ${path} could not be read as JSON, as when it was cut short.`,
    });
  });

  it("when a file is no JSON", () => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 1 });
    const path = join(folder, "notes.json");
    writeFileSync(path, "no part at all");
    expect(joinPreparationParts(folder, CHANGE, 1)).toEqual({
      kind: "refused",
      reason: `The file ${path} could not be read as JSON, as when it was cut short.`,
    });
  });

  it("when a file is not of the schema", () => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 1 });
    const path = join(folder, "outcomes.json");
    writeFileSync(path, "[]");
    expect(joinPreparationParts(folder, CHANGE, 1)).toEqual({
      kind: "refused",
      reason: `The file ${path} is JSON, but not a part of a preparation as this tool writes one.`,
    });
  });

  it("when a part lacks a test file that it should hold, though it holds that file for another package", () => {
    const folder = makeFolder();
    const path = writePart(folder, { index: 1, count: 3, prepared: [CART_A_FAILS_FOR_THE_TOP] });
    expect(joinPreparationParts(folder, CHANGE, 3)).toEqual({
      kind: "refused",
      reason: `The file ${path} holds part 1 of 3 without ${CART_A}, a test file of that part.`,
    });
  });

  it("when a part holds a test file that it should not, of another part or of none", () => {
    const own = preparedInPart(1, 3);
    const ofAnotherPart = preparedInPart(2, 3);
    const ofNoPart: Preparation = [{ kind: "failing", file: "src/new.test.ts", inPackage: "", output: "" }];
    for (const [foreign, file] of [
      [ofAnotherPart, CART_B],
      [ofNoPart, "src/new.test.ts"],
    ] as const) {
      const folder = makeFolder();
      const path = writePart(folder, { index: 1, count: 3, prepared: [...own, ...foreign] });
      expect(joinPreparationParts(folder, CHANGE, 3)).toEqual({
        kind: "refused",
        reason: `The file ${path} holds part 1 of 3 with ${file}, which is no test file of that part.`,
      });
    }
  });

  it("when a part holds a test file twice", () => {
    const folder = makeFolder();
    const prepared = [...preparedInPart(1, 3), CART_A_FAILS_FOR_THE_TOP];
    const path = writePart(folder, { index: 1, count: 3, prepared });
    expect(joinPreparationParts(folder, CHANGE, 3)).toEqual({
      kind: "refused",
      reason: `The file ${path} holds part 1 of 3 with the test file ${CART_A} twice.`,
    });
  });

  it("when two files say to be the same part, also with no part missing", () => {
    const folder = makeFolder();
    const first = writePart(folder, { index: 1, count: 2 });
    writePart(folder, { index: 2, count: 2 });
    const again = writePart(folder, { index: 1, count: 2, name: "again/1.json" });
    expect(joinPreparationParts(folder, CHANGE, 2)).toEqual({
      kind: "refused",
      reason: `The files ${first} and ${again} both say that they hold part 1 of 2.`,
    });
  });

  it("when a part was made for another number of parts", () => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 2 });
    const path = writePart(folder, { index: 2, count: 3 });
    expect(joinPreparationParts(folder, CHANGE, 2)).toEqual({
      kind: "refused",
      reason: `The file ${path} holds a part of a preparation made in 3 parts, and this one is made in 2.`,
    });
  });

  it("when a part was made for another commit", () => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 2 });
    const change = { ...CHANGE, commit: CommitIdSchema.parse(OTHER_COMMIT) };
    const path = writePart(folder, { index: 2, count: 2, change });
    expect(joinPreparationParts(folder, CHANGE, 2)).toEqual({
      kind: "refused",
      reason: `The file ${path} holds a part made for the commit ${OTHER_COMMIT}, and the project is at ${COMMIT}.`,
    });
  });

  it.each<[string, Partial<ChangeToPrepare>]>([
    ["patch", { patch: "another patch" }],
    [
      "number of wrong changes, as with another --most",
      { targets: [{ file: SOURCE, text: "the code", mutants: [FIRST_WRONG_CHANGE] }] },
    ],
    [
      "wrong change at the same place",
      {
        targets: [
          {
            file: SOURCE,
            text: "the code",
            mutants: [{ ...FIRST_WRONG_CHANGE, replacement: '"he"' }, SECOND_WRONG_CHANGE],
          },
        ],
      },
    ],
    ["number of test files to run", { tests: TESTS.slice(0, -1) }],
    [
      "test file to run",
      { tests: TESTS.map((test) => (test.file === TOP_TEST ? { ...test, file: "src/new.test.ts" } : test)) },
    ],
    [
      "package of a test file to run",
      { tests: TESTS.map((test) => (test.file === TOP_TEST ? { ...test, inPackage: CART } : test)) },
    ],
  ])("when a part was made for the same commit and another change: another %s", (_, other) => {
    const folder = makeFolder();
    writePart(folder, { index: 1, count: 2 });
    const path = writePart(folder, { index: 2, count: 2, change: { ...CHANGE, ...other } });
    expect(joinPreparationParts(folder, CHANGE, 2)).toEqual({
      kind: "refused",
      reason: `The file ${path} holds a part made for the same commit and another change: another patch, other wrong changes or other test files.`,
    });
  });
});
