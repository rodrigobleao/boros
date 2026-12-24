import { z } from "zod";

/** The longest path that macOS takes. Linux takes more, but a project is checked out on both. */
const MAX_GENERATED_PATH_CHARS = 1_024;

/** A lock file for each package manager or language of a project. Far more is a pattern written out. */
const MAX_GENERATED_PATHS = 20;

/** What stands between the folders of a path as git reports it, on every system. */
const PATH_SEPARATOR = "/";

/** The part of a path that leaves its folder. */
const PARENT = "..";

/**
 * A file of the working tree, named from the root of the repository with forward slashes, as git
 * reports it: the name is compared with what git says as it is, and is no pattern.
 */
const GeneratedPathSchema = z
  .string()
  .min(1)
  .max(MAX_GENERATED_PATH_CHARS)
  .refine((path) => !path.startsWith(PATH_SEPARATOR), {
    message: "A file that a program makes is named from the root of the repository, with no / first.",
  })
  .refine((path) => !path.split(PATH_SEPARATOR).includes(PARENT), {
    message: "A file that a program makes is inside the repository: its path has no .. part.",
  });

/** The files of a project that a program makes. None when left out. */
export const GeneratedSchema = z.array(GeneratedPathSchema).max(MAX_GENERATED_PATHS).default([]);
