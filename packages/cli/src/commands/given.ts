import {
  CommitPrefixSchema,
  ID_MAX_CHARS,
  MIN_COMMIT_PREFIX_CHARS,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { EXIT_USAGE, USAGE } from "../constants.ts";

/**
 * A value that the command line was given, read by its schema. A value that is left out and one that
 * is refused are answered apart: the first by how boros is used, the second by one sentence that
 * names the option and what it takes, so that whoever typed it knows what was wrong.
 */
export type Given<Value> =
  | { readonly kind: "read"; readonly value: Value }
  | { readonly kind: "missing" }
  | { readonly kind: "refused"; readonly why: string };

export const STREAM_ID_RULE = `a stream id is made of letters, digits, "-" and "_", begins with a letter or a digit, and has at most ${ID_MAX_CHARS} characters`;

export const COMMIT_RULE = `--commit takes the id of the commit, or a beginning of it of at least ${MIN_COMMIT_PREFIX_CHARS} characters of 0-9 and a-f`;

/** The stream that a command names, as its argument. */
export function streamGiven(written: string | undefined): Given<StreamId> {
  if (written === undefined) return { kind: "missing" };
  const parsed = StreamIdSchema.safeParse(written);
  if (parsed.success) return { kind: "read", value: parsed.data };
  return { kind: "refused", why: `${JSON.stringify(written)} is not a stream id: ${STREAM_ID_RULE}` };
}

/** The commit that `--commit` names, by its whole id or a beginning of it. It is never looked up. */
export function commitGiven(written: string): Given<string> {
  const parsed = CommitPrefixSchema.safeParse(written);
  return parsed.success ? { kind: "read", value: parsed.data } : { kind: "refused", why: COMMIT_RULE };
}

const IssueNumberGivenSchema = z
  .string()
  .regex(/^#?[1-9][0-9]{0,8}$/)
  .transform((written) => Number(written.replace("#", "")));

export function issueNumberGiven(written: string | undefined): Given<number> {
  if (written === undefined) return { kind: "missing" };
  const parsed = IssueNumberGivenSchema.safeParse(written);
  if (parsed.success) return { kind: "read", value: parsed.data };
  return {
    kind: "refused",
    why: `${JSON.stringify(written)} is not the number of an issue: issues takes a whole number, as in boros issues 12`,
  };
}

/** Says how boros is used: the command does not exist, or something it needs was left out. */
export function printUsageAndRefuse(): number {
  process.stderr.write(USAGE);
  return EXIT_USAGE;
}

/** Says in one sentence why a value was refused, and nothing else. */
export function refuseWithSentence(why: string): number {
  process.stderr.write(`boros: ${why}\n`);
  return EXIT_USAGE;
}

/** Answers a value that could not be read. */
export function answerUnreadableValue(wrong: Exclude<Given<unknown>, { kind: "read" }>): number {
  return wrong.kind === "missing" ? printUsageAndRefuse() : refuseWithSentence(wrong.why);
}
