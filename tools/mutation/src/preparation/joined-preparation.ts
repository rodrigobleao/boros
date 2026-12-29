import { globSync } from "node:fs";
import { join } from "node:path";
import type { Preparation, PreparedTest } from "../runs/outcome.ts";
import { isSameTest } from "./preparation.ts";
import {
  type PreparationPart,
  type RefusedPreparation,
  readPreparationPart,
  writtenFormOfPreparedTest,
} from "./preparation-file.ts";
import { type ChangeToPrepare, digestOfChange, digestOfJson, testsOfPart } from "./preparation-part.ts";

const PART_FILE_PATTERN = "**/*.json";

const PREPARATION_NAME_CHARS = 12;

export type JoinedPreparation =
  { readonly kind: "joined"; readonly name: string; readonly preparation: Preparation } | RefusedPreparation;

type PartInFile = { readonly path: string; readonly part: PreparationPart };

type ReadParts =
  { readonly kind: "read"; readonly parts: ReadonlyMap<number, PartInFile> } | RefusedPreparation;

type WantedParts = Pick<ChangeToPrepare, "commit" | "tests"> & {
  readonly count: number;
  readonly change: string;
};

function describeWrongOriginOfPart(part: PreparationPart, wanted: WantedParts): string | undefined {
  if (part.count !== wanted.count)
    return `holds a part of a preparation made in ${part.count} parts, and this one is made in ${wanted.count}`;
  if (part.commit !== wanted.commit)
    return `holds a part made for the commit ${part.commit}, and the project is at ${wanted.commit}`;
  if (part.change !== wanted.change)
    return "holds a part made for the same commit and another change: another patch, other wrong changes or other test files";
  return undefined;
}

function describeWrongTestsOfPart(part: PreparationPart, wanted: WantedParts): string | undefined {
  const { tests } = part;
  const expected = testsOfPart(wanted.tests, part);
  const holdsPart = `holds part ${part.index} of ${part.count}`;
  const lacking = expected.find((test) => !tests.some((held) => isSameTest(held, test)));
  if (lacking !== undefined) return `${holdsPart} without ${lacking.file}, a test file of that part`;
  const foreign = tests.find((held) => !expected.some((test) => isSameTest(test, held)));
  if (foreign !== undefined) return `${holdsPart} with ${foreign.file}, which is no test file of that part`;
  const repeated = tests.find((held, place) => tests.findIndex((one) => isSameTest(one, held)) !== place);
  if (repeated !== undefined) return `${holdsPart} with the test file ${repeated.file} twice`;
  return undefined;
}

function namePreparation(preparation: Preparation, count: number): string {
  return digestOfJson([count, preparation.map(writtenFormOfPreparedTest)]).slice(0, PREPARATION_NAME_CHARS);
}

function refusePreparation(reason: string): RefusedPreparation {
  return { kind: "refused", reason };
}

function readWantedParts(paths: readonly string[], wanted: WantedParts): ReadParts {
  const parts = new Map<number, PartInFile>();
  for (const path of paths) {
    const read = readPreparationPart(path);
    if (read.kind === "refused") return read;
    const { part } = read;
    const wrong = describeWrongOriginOfPart(part, wanted) ?? describeWrongTestsOfPart(part, wanted);
    if (wrong !== undefined) return refusePreparation(`The file ${path} ${wrong}.`);
    const other = parts.get(part.index);
    if (other !== undefined)
      return refusePreparation(
        `The files ${other.path} and ${path} both say that they hold part ${part.index} of ${part.count}.`,
      );
    parts.set(part.index, { path, part });
  }
  return { kind: "read", parts };
}

export function joinPreparationParts(
  folder: string,
  change: ChangeToPrepare,
  count: number,
): JoinedPreparation {
  const { commit, tests } = change;
  const names = globSync(PART_FILE_PATTERN, { cwd: folder }).sort();
  if (names.length === 0)
    return refusePreparation(
      `The folder ${folder} is not there or holds no part of a preparation (${PART_FILE_PATTERN}).`,
    );
  const paths = names.map((name) => join(folder, name));
  const read = readWantedParts(paths, { count, commit, tests, change: digestOfChange(change) });
  if (read.kind !== "read") return read;
  const indexes = Array.from({ length: count }, (_, place) => place + 1);
  const missing = indexes.filter((index) => !read.parts.has(index));
  if (missing.length > 0)
    return refusePreparation(
      `The folder ${folder} lacks these of the ${count} parts of the preparation: ${missing.join(", ")}.`,
    );
  const placeOfTest = (test: PreparedTest): number => tests.findIndex((one) => isSameTest(one, test));
  const preparation = [...read.parts.values()]
    .flatMap(({ part }) => part.tests)
    .sort((one, other) => placeOfTest(one) - placeOfTest(other));
  return { kind: "joined", name: namePreparation(preparation, count), preparation };
}
