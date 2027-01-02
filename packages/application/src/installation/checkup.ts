import { type Policy, ProjectIdSchema } from "@boros/kernel";
import { z } from "zod";
import type { Isolation } from "../agent/run-contract.ts";
import { saidBy } from "../log/troubles.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { WrittenIsolation } from "./written-settings.ts";

/** A name is a few words for the thing that was looked at, never a sentence. */
const MAX_NAME_CHARS = 60;

/** One sentence, with room for the names and the numbers it quotes. */
export const MAX_SEEN_CHARS = 400;

/** What to do is a few sentences: anything longer is a manual, and belongs in one. */
const MAX_ADVICE_CHARS = 600;

/** The longest path that a system takes. */
const MAX_WHERE_CHARS = 4_096;

/** Enough of what a program or a file said to find the cause, and never a whole log. */
export const MAX_SAID_CHARS = 2_000;

/** One part looks at a few things for each project. More findings than this is a report of its own. */
export const MAX_FINDINGS_OF_A_PART = 100;

/** What is said of a part whose look failed, and what its owner can do about that. */
const LOOK_FAILED = "This could not be looked at: the check itself failed.";
const LOOK_FAILED_ADVICE =
  "Run the check again. If it fails the same way, what it said is where to look, and it is worth reporting.";

const common = {
  /** What was looked at, named the same way every time. */
  name: z.string().min(1).max(MAX_NAME_CHARS),
  /** The project it was looked at for, when it is of one project and not of the whole installation. */
  project: ProjectIdSchema.optional(),
  /** What was seen, in one sentence that boros wrote: no path of the machine, and nothing a program printed. */
  seen: z.string().min(1).max(MAX_SEEN_CHARS),
};

const kept = {
  /** The path of this machine that the finding is about. It never leaves the machine. */
  where: z.string().max(MAX_WHERE_CHARS).optional(),
  /** What a program or a file said, as it said it. It never leaves the machine either. */
  said: z.string().max(MAX_SAID_CHARS).optional(),
};

const advice = z.string().min(1).max(MAX_ADVICE_CHARS);

export const FindingSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...common, ...kept, status: z.literal("ok") }),
  z.strictObject({ ...common, ...kept, status: z.literal("warn"), advice }),
  z.strictObject({ ...common, ...kept, status: z.literal("wrong"), advice }),
  z.strictObject({ ...common, ...kept, status: z.literal("absent") }),
]);
export type Finding = z.infer<typeof FindingSchema>;

/**
 * What of a finding may leave the machine, as in an answer of the API: its name, how the thing is,
 * the sentence that boros wrote and the advice. Never a path of the machine, and never what a
 * program or a file said, which may hold anything.
 */
export const PublicFindingSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...common, status: z.literal("ok") }),
  z.strictObject({ ...common, status: z.literal("warn"), advice }),
  z.strictObject({ ...common, status: z.literal("wrong"), advice }),
  z.strictObject({ ...common, status: z.literal("absent") }),
]);
export type PublicFinding = z.infer<typeof PublicFindingSchema>;

export type IsolationAsInstalled = {
  readonly isolation: Isolation;
  readonly writtenIsolation: WrittenIsolation;
};

/** What there is to look at: the projects whose files could be read, and the policy when its file could. */
export type Installed = {
  readonly projects: readonly ProjectConfig[];
  readonly hasProjectNotRead?: boolean | undefined;
  readonly policy?: Policy | undefined;
  readonly isolation?: Isolation | undefined;
  readonly writtenIsolation?: WrittenIsolation | undefined;
  readonly policyFile?: string | undefined;
};

/**
 * A part of the installation that can look at itself: a program that boros starts, a file that it
 * reads, a service that it calls. An adapter implements it for what it knows of its own technology.
 */
export interface Examinable {
  /** What it looks at, named the same way every time: the name of the finding when the look itself fails. */
  readonly about: string;
  /**
   * Looks, and answers what it found, in the same order whenever the installation is the same. It
   * changes nothing, spends nothing and asks nobody anything. It may fail, and then the failure is
   * the finding.
   */
  examine(installed: Installed): Promise<Finding[]>;
}

function cut(text: string, most: number): string {
  return text.slice(0, most);
}

/** A finding within the sizes that a finding may have: what is too long is cut, since a look never fails for it. */
function bounded(finding: Finding): Finding {
  const { where, said } = finding;
  const held = {
    ...finding,
    name: cut(finding.name, MAX_NAME_CHARS),
    seen: cut(finding.seen, MAX_SEEN_CHARS),
    ...(where === undefined ? {} : { where: cut(where, MAX_WHERE_CHARS) }),
    ...(said === undefined ? {} : { said: cut(said, MAX_SAID_CHARS) }),
  };
  return "advice" in held ? { ...held, advice: cut(held.advice, MAX_ADVICE_CHARS) } : held;
}

/** What one part found. A part that fails is itself a thing that is wrong, with what the failure said. */
async function lookOf(part: Examinable, installed: Installed): Promise<Finding[]> {
  try {
    return (await part.examine(installed)).slice(0, MAX_FINDINGS_OF_A_PART).map(bounded);
  } catch (failure) {
    const failed = {
      name: part.about,
      status: "wrong",
      seen: LOOK_FAILED,
      advice: LOOK_FAILED_ADVICE,
    } as const;
    return [bounded({ ...failed, said: saidBy(failure) })];
  }
}

/**
 * Asks each part of an installation to look at itself, and gathers what they found: the parts in
 * the order given, and the findings of each in the order it gave them. The parts look at the same
 * time, and one that fails keeps no other from looking. Nothing is changed, here or by any part.
 */
export async function checkUp(parts: readonly Examinable[], installed: Installed): Promise<Finding[]> {
  return (await Promise.all(parts.map((part) => lookOf(part, installed)))).flat();
}

/** Whether boros can work, by what was found: nothing is wrong. */
export function canWork(findings: readonly Pick<Finding, "status">[]): boolean {
  return findings.every((finding) => finding.status !== "wrong");
}

/** A finding as it may leave the machine. */
export function publicOf(finding: Finding): PublicFinding {
  const { where: _where, said: _said, ...told } = finding;
  return told;
}
