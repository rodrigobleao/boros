import { z } from "zod";
import { CardType, Reference } from "./domain";
import { Risk } from "./settings";

/**
 * A head's request to write a spec in the Spec Kit format (ADR 0036) into a project's repository. The heart renders
 * it into `specs/<NNN>-<name>/` and checks the result with the same reader that turns specs into cards, so this
 * schema only fixes the shape: what the files must say is the reader's to judge.
 */

const Line = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\r\n]*$/, "must be a single line");
const Text = z.string().trim().min(1).max(20_000);

/** A story of spec.md; its number is its place in `stories`, from 1. */
export const SpecStory = z.object({
  title: Line,
  /** 1 for P1, the most important; defaults to the story's number. */
  priority: z.number().int().positive().optional(),
  description: Text,
  why: Line.optional(),
  independentTest: Line.optional(),
  /** One "Given …, When …, Then …" sentence each. */
  scenarios: z.array(Line).min(1),
});
export type SpecStory = z.infer<typeof SpecStory>;

export const SpecTask = z.object({
  /** What the task does, naming the files it writes (they become the phase's write scope). */
  description: Line,
  /** Can run in parallel with the phase's other tasks: Spec Kit's `[P]` marker. */
  parallel: z.boolean().optional(),
});
export type SpecTask = z.infer<typeof SpecTask>;

export const SPEC_PHASE_KINDS = ["setup", "foundational", "story", "polish"] as const;

export const SpecPhase = z
  .object({
    kind: z.enum(SPEC_PHASE_KINDS),
    /** A story phase's story number, as numbered in `stories`. */
    story: z.number().int().positive().optional(),
    purpose: Line.optional(),
    tasks: z.array(SpecTask).min(1),
  })
  .refine(
    (p) => (p.kind === "story") === (p.story !== undefined),
    "a story phase names its story, and no other phase does",
  );
export type SpecPhase = z.infer<typeof SpecPhase>;

/** A file of the spec's contracts/ folder, by its path inside that folder. */
export const SpecContract = z.object({
  path: z
    .string()
    .regex(/^[\w.-]+(\/[\w.-]+)*$/, "a relative path inside contracts/")
    .refine((p) => !p.split("/").some((part) => part === "." || part === ".."), "no . or .. parts"),
  content: Text,
});
export type SpecContract = z.infer<typeof SpecContract>;

export const SpecPlan = z.object({
  summary: Text,
  /** The plan's Technical Context section, as Markdown. */
  technicalContext: Text.optional(),
  /** The plan's Project Structure, a tree of the folders it touches. */
  structure: Text.optional(),
  skills: z.array(Line).default([]),
  references: z.array(Reference).default([]),
});
export type SpecPlan = z.infer<typeof SpecPlan>;

export const CreateSpecAction = z.object({
  action: z.literal("create_spec"),
  /** The spec folder's name after its number: `specs/<NNN>-<name>/`. */
  name: z
    .string()
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lower-case words joined by hyphens"),
  title: Line,
  /** What was asked, in the asker's words: the spec's Input line. */
  input: Line,
  stories: z.array(SpecStory).min(1),
  edgeCases: z.array(Line).default([]),
  requirements: z.array(Line).min(1),
  successCriteria: z.array(Line).default([]),
  plan: SpecPlan,
  phases: z.array(SpecPhase).min(1),
  contracts: z.array(SpecContract).default([]),
  dataModel: Text.optional(),
  research: Text.optional(),
});
export type CreateSpecAction = z.infer<typeof CreateSpecAction>;

/** One spec of a head's create_spec: the spec of one repository, which the project's only one when `repo` is absent. */
export const RepositorySpec = CreateSpecAction.omit({ action: true }).extend({
  repo: z.string().trim().min(1).optional(),
});
export type RepositorySpec = z.infer<typeof RepositorySpec>;

/**
 * A head's create_spec (ADR 0036): one spec per repository the request changes. The heart checks each with the spec
 * reader, commits it to `specs/<NNN>-<name>/` through a docs pull request per repository, and creates one card per
 * phase of its tasks.md, with this version, type and risk.
 */
export const CreateSpecHeadAction = z.object({
  action: z.literal("create_spec"),
  /** The phase cards' version (milestone). */
  version: z.string().trim().min(1).max(60),
  type: CardType.default("feat"),
  risk: Risk.default("medium"),
  specs: z
    .array(RepositorySpec)
    .min(1)
    .max(10)
    .refine(
      (specs) => new Set(specs.map((s) => s.repo ?? "")).size === specs.length,
      "one spec per repository",
    ),
});
export type CreateSpecHeadAction = z.infer<typeof CreateSpecHeadAction>;
