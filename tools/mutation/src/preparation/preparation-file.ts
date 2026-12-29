import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { z } from "zod";
import { MODULE } from "../mutants/mutant.ts";
import type { Preparation, PreparedTest } from "../runs/outcome.ts";
import { groupScopesByFile, reachKeysOfScopes } from "../runs/reach.ts";
import { type ChangeToPrepare, digestOfChange, type PlaceOfPart } from "./preparation-part.ts";

const PreparedTestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("passing"),
    file: z.string(),
    inPackage: z.string(),
    ms: z.int().min(0),
    reached: z.record(z.string(), z.array(z.int().min(MODULE))).transform(reachKeysOfScopes),
  }),
  z.strictObject({
    kind: z.literal("failing"),
    file: z.string(),
    inPackage: z.string(),
    output: z.string(),
  }),
]);

const PreparationPartSchema = z
  .strictObject({
    index: z.int().min(1),
    count: z.int(),
    commit: CommitIdSchema,
    change: z.hash("sha256"),
    tests: z.array(PreparedTestSchema),
  })
  .refine(({ index, count }) => index <= count);

export type PreparationPart = z.infer<typeof PreparationPartSchema>;

export type RefusedPreparation = { readonly kind: "refused"; readonly reason: string };

export type ReadPreparationPart =
  { readonly kind: "read"; readonly part: PreparationPart } | RefusedPreparation;

export function writtenFormOfPreparedTest(test: PreparedTest): z.input<typeof PreparedTestSchema> {
  const { file, inPackage } = test;
  switch (test.kind) {
    case "passing": {
      const reachedScopes = groupScopesByFile(test.reached);
      return { kind: test.kind, file, inPackage, ms: Math.round(test.ms), reached: reachedScopes };
    }
    case "failing":
      return { kind: test.kind, file, inPackage, output: test.output };
  }
}

function writeWholeFileOrNone(path: string, text: string): void {
  const unfinished = `${path}.unfinished`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(unfinished, text);
    renameSync(unfinished, path);
  } finally {
    rmSync(unfinished, { force: true });
  }
}

export function writePreparationPart(
  path: string,
  change: ChangeToPrepare,
  { index, count }: PlaceOfPart,
  preparation: Preparation,
): void {
  const written: z.input<typeof PreparationPartSchema> = {
    index,
    count,
    commit: change.commit,
    change: digestOfChange(change),
    tests: preparation.map(writtenFormOfPreparedTest),
  };
  writeWholeFileOrNone(path, JSON.stringify(written));
}

export function readPreparationPart(path: string): ReadPreparationPart {
  try {
    const parsed = PreparationPartSchema.safeParse(JSON.parse(readFileSync(path).toString()));
    if (parsed.success) return { kind: "read", part: parsed.data };
    const reason = `The file ${path} is JSON, but not a part of a preparation as this tool writes one.`;
    return { kind: "refused", reason };
  } catch {
    const reason = `The file ${path} could not be read as JSON, as when it was cut short.`;
    return { kind: "refused", reason };
  }
}
