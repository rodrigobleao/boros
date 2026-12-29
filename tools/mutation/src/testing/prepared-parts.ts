import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import type { Mutant } from "../mutants/mutant.ts";
import { writePreparationPart } from "../preparation/preparation-file.ts";
import { type ChangeToPrepare, type PlaceOfPart, testsOfPart } from "../preparation/preparation-part.ts";
import type { Preparation, PreparedTest, Test } from "../runs/outcome.ts";
import { AT_ROOT } from "../runs/tests.ts";

export const CART = "packages/cart";
export const CART_A = "packages/cart/src/a.test.ts";
export const CART_B = "packages/cart/src/b.test.ts";
export const CART_C = "packages/cart/src/c.test.ts";
export const TOP_TEST = "src/top.test.ts";
export const SOURCE = "packages/cart/src/price.ts";

export const CART_A_FAILS_FOR_THE_TOP: PreparedTest = {
  kind: "failing",
  file: CART_A,
  inPackage: "",
  output: "no cart here",
};

export const WHOLE: Preparation = [
  { kind: "passing", file: CART_A, inPackage: CART, ms: 40, reached: new Set([`${SOURCE}:-1`]) },
  {
    kind: "passing",
    file: CART_B,
    inPackage: CART,
    ms: 30,
    reached: new Set([`${SOURCE}:-1`, `${SOURCE}:45`]),
  },
  { kind: "failing", file: CART_C, inPackage: CART, output: "it failed" },
  CART_A_FAILS_FOR_THE_TOP,
  { kind: "passing", file: TOP_TEST, inPackage: "", ms: 50, reached: new Set() },
];

export const TESTS: readonly Test[] = WHOLE.map(({ file, inPackage }) => ({
  file,
  inPackage,
  runner: AT_ROOT,
}));

export const FIRST_WRONG_CHANGE: Mutant = {
  file: SOURCE,
  line: 2,
  kind: "text",
  start: 50,
  end: 56,
  replacement: '""',
  at: 50,
  shown: 'the text "held" emptied',
  scope: 45,
};

export const SECOND_WRONG_CHANGE: Mutant = { ...FIRST_WRONG_CHANGE, line: 3, start: 60, end: 66, at: 60 };

export const COMMIT = "a".repeat(40);
export const OTHER_COMMIT = "b".repeat(40);

export const CHANGE: ChangeToPrepare = {
  commit: CommitIdSchema.parse(COMMIT),
  patch: "the patch",
  targets: [{ file: SOURCE, text: "the code", mutants: [FIRST_WRONG_CHANGE, SECOND_WRONG_CHANGE] }],
  tests: TESTS,
};

export function preparedInPart(index: number, count: number, whole: Preparation = WHOLE): Preparation {
  const own = testsOfPart(TESTS, { index, count });
  return whole.filter((one) =>
    own.some((test) => test.file === one.file && test.inPackage === one.inPackage),
  );
}

export type PartToWrite = {
  readonly name?: string;
  readonly index: number;
  readonly count: number;
  readonly change?: ChangeToPrepare;
  readonly prepared?: Preparation;
};

export function writePart(
  folder: string,
  {
    index,
    count,
    name = `${index}.json`,
    change = CHANGE,
    prepared = preparedInPart(index, count),
  }: PartToWrite,
): string {
  const path = join(folder, name);
  mkdirSync(dirname(path), { recursive: true });
  writePreparationPart(path, change, { index, count }, prepared);
  return path;
}

export function writePartThatReachesNothing(path: string, change: ChangeToPrepare, part: PlaceOfPart): void {
  const prepared = testsOfPart(change.tests, part).map(
    ({ file, inPackage }): PreparedTest => ({
      kind: "passing",
      file,
      inPackage,
      ms: 10,
      reached: new Set(),
    }),
  );
  writePreparationPart(path, change, part, prepared);
}
