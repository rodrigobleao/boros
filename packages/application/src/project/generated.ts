import { listPathsToCome, type PathPattern, pathOfPattern, pathPatternSchemaOf } from "@boros/kernel";
import { z } from "zod";

/** The longest path that macOS takes. Linux takes more, but a project is checked out on both. */
const MAX_GENERATED_PATH_CHARS = 1_024;

/** A lock file for each package manager or language of a project. Far more is a pattern written out. */
const MAX_GENERATED_PATHS = 20;

/**
 * A file of the working tree, named from the root of the repository with forward slashes, as git
 * reports it: the name is compared with what git says as it is, and is no pattern.
 */
const GeneratedPathSchema = z
  .string()
  .min(1)
  .max(MAX_GENERATED_PATH_CHARS)
  .refine((path) => !path.startsWith("/"), {
    message: "A file that a program makes is named from the root of the repository, with no / first.",
  })
  .refine((path) => !path.split("/").includes(".."), {
    message: "A file that a program makes is inside the repository: its path has no .. part.",
  });

/** The files of a project that a program makes. None when left out. */
export const GeneratedSchema = z
  .array(pathPatternSchemaOf(GeneratedPathSchema))
  .max(MAX_GENERATED_PATHS)
  .default([]);

export function takeMarksOffGeneratedPaths<Written extends { readonly generated: readonly PathPattern[] }>({
  generated,
  ...rest
}: Written) {
  const toCome: readonly string[] = listPathsToCome(generated);
  return {
    ...rest,
    generated: generated.map(pathOfPattern),
    ...(toCome.length === 0 ? {} : { generatedToCome: toCome }),
  };
}
