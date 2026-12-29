import { createHash } from "node:crypto";
import type { CommitId } from "@boros/kernel";
import type { Target, Test } from "../runs/outcome.ts";

const HASH = "sha256";

export type PlaceOfPart = { readonly index: number; readonly count: number };

export type ChangeToPrepare = {
  readonly commit: CommitId;
  readonly patch: string;
  readonly targets: readonly Target[];
  readonly tests: readonly Test[];
};

export function testsOfPart(tests: readonly Test[], { index, count }: PlaceOfPart): Test[] {
  return tests.filter((_, place) => place % count === index - 1);
}

export function digestOfJson(content: unknown): string {
  return createHash(HASH).update(JSON.stringify(content)).digest("hex");
}

export function digestOfChange({ patch, targets, tests }: ChangeToPrepare): string {
  const wrongChanges = targets.flatMap(({ mutants }) => mutants);
  const testsToRun = tests.map(({ file, inPackage }) => [file, inPackage]);
  return digestOfJson([patch, wrongChanges, testsToRun]);
}
