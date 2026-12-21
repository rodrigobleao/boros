import { z } from "zod";

/** An area's name: its file is `.claude/rules/lessons/<name>.md`; `general` is the always-loaded file's own name. */
const areaName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, "lower case letters, digits and dashes")
  .refine((name) => name !== "general", "general is the always-loaded file, not an area");

/** One area of a project's lessons (HEART-178). */
const lessonArea = z.object({
  /** Repository-relative globs: the area file's `paths:` frontmatter, and paths a lesson naming one belongs here. */
  paths: z.array(z.string().trim().min(1)).min(1),
  /** Words or names (case-insensitive) that place a lesson mentioning them in this area. */
  words: z.array(z.string().trim().min(1)).default([]),
});

export type LessonAreaRule = z.infer<typeof lessonArea>;

/** A project's lesson rules: its areas, and the words that keep a lesson in the always-loaded file. */
const lessonRules = z.object({
  /**
   * Words or names (case-insensitive) of lessons every session needs whatever it works on (the toolchain, the
   * sandbox): a lesson mentioning one stays in the general file, whatever area it also matches.
   */
  general: z.array(z.string().trim().min(1)).default([]),
  /** The areas, in order: a tie goes to the first. */
  areas: z.record(areaName, lessonArea),
});

export type LessonRules = z.infer<typeof lessonRules>;

/**
 * `lessons`: where a project's lessons go (HEART-178, ADR 0085). Each new lesson is written into the area file whose
 * rule it matches best (`.claude/rules/lessons/<area>.md`, loaded by Claude Code only for files under its `paths:`),
 * or into the small always-loaded `general.md` when it matches none. Defaulted, so an older settings file still loads.
 */
export const lessonsSection = z
  .object({
    /** Lines a merged lessons pull request added to one area file since its last consolidation that make a card. */
    consolidateAfter: z.number().int().min(1),
    /** An area file holding more lessons than this gets a consolidation card, however few were added. */
    maxLines: z.number().int().min(1),
    /**
     * Consolidation cards a project gets per day at most (ADR 0115, upkeep): one card covers every lesson file due, so
     * the upkeep costs one card a day, not one per area. Defaulted, so an older settings file still loads.
     */
    cardsPerDay: z.number().int().min(1).default(1),
    /** The rules of a project that has none of its own below. */
    defaults: lessonRules,
    /** project slug -> that project's rules, replacing `defaults` entirely. */
    projects: z.record(z.string(), lessonRules),
  })
  .default({
    consolidateAfter: 10,
    maxLines: 80,
    cardsPerDay: 1,
    defaults: { general: [], areas: {} },
    projects: {},
  });
