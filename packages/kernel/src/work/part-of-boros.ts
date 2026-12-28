import { z } from "zod";
import { CommitIdSchema } from "./plan.ts";

export const MAX_PART_OF_BOROS_NAME_CHARS = 120;
export const MAX_PART_OF_BOROS_PATH_CHARS = 400;
export const MAX_PART_OF_BOROS_PATHS = 20;

export const PartOfBorosSchema = z
  .object({
    kind: z.enum(["rule", "brief", "gate", "setup"]),
    name: z.string().min(1).max(MAX_PART_OF_BOROS_NAME_CHARS),
    paths: z.array(z.string().min(1).max(MAX_PART_OF_BOROS_PATH_CHARS)).max(MAX_PART_OF_BOROS_PATHS),
  })
  .readonly();
export type PartOfBoros = z.infer<typeof PartOfBorosSchema>;

export const partNamedFields = { partOfBoros: PartOfBorosSchema.optional() };

export const CauseLiesInSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("work") }),
  z.object({ kind: z.literal("boros"), part: PartOfBorosSchema }),
]);
export type CauseLiesIn = z.infer<typeof CauseLiesInSchema>;

export const NewVersionSchema = z.object({ borosCommit: CommitIdSchema, part: PartOfBorosSchema });
export type NewVersion = z.infer<typeof NewVersionSchema>;

export type MayNamePartOfBoros = { readonly partOfBoros?: PartOfBoros | undefined };

type OutcomeThatMayNamePart = { readonly kind: string } & MayNamePartOfBoros;

export function copyPartOfBorosWhenNamed({ partOfBoros }: OutcomeThatMayNamePart): {
  partOfBoros?: PartOfBoros;
} {
  return partOfBoros === undefined ? {} : { partOfBoros };
}

export function partNamedByReportOrBefore(
  said: readonly MayNamePartOfBoros[],
  before: PartOfBoros | undefined,
): PartOfBoros | undefined {
  return said.find(({ partOfBoros }) => partOfBoros !== undefined)?.partOfBoros ?? before;
}

export function isPartOfBorosChanged({ paths }: PartOfBoros, changedPaths: readonly string[]): boolean {
  return paths.some((path) =>
    changedPaths.some((changed) => changed === path || changed.startsWith(`${path}/`)),
  );
}
