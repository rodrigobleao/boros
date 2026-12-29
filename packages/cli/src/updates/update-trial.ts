import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "@boros/jobs";
import { CommitIdSchema, isAbsence } from "@boros/kernel";
import { z } from "zod";
import { UPDATE_TRIAL_FILE } from "../constants.ts";
import { parseJsonOrKeepText } from "./update-rehearsal.ts";

const LimitsOfTrialSchema = z
  .object({
    proveWithinMinutes: z.number().int().positive(),
    maxEndsBeforeProof: z.number().int().nonnegative(),
  })
  .readonly();

const EndOfLastStartSchema = z.object({ how: z.string().min(1), lastPrinted: z.string() }).readonly();

const VerdictToGiveUpSchema = z.object({ why: z.string().min(1) }).readonly();

const TrialOfUpdateSchema = z
  .object({
    folder: z.string().min(1),
    left: CommitIdSchema,
    taken: CommitIdSchema,
    limits: LimitsOfTrialSchema,
    timesStarted: z.number().int().nonnegative(),
    endOfLastStart: EndOfLastStartSchema.optional(),
    givenUp: VerdictToGiveUpSchema.optional(),
  })
  .readonly();
export type TrialOfUpdate = z.infer<typeof TrialOfUpdateSchema>;

export type TrialRead =
  | { readonly kind: "none" }
  | { readonly kind: "open"; readonly trial: TrialOfUpdate }
  | { readonly kind: "unreadable"; readonly found: string };

function pathOfTrialIn(dataDir: string): string {
  return join(dataDir, UPDATE_TRIAL_FILE);
}

export function replaceTrialOfUpdate(dataDir: string, trial: TrialOfUpdate): void {
  writeWhole(pathOfTrialIn(dataDir), trial);
}

export function openTrialOfUpdate(
  dataDir: string,
  taking: Pick<TrialOfUpdate, "folder" | "left" | "taken" | "limits">,
): void {
  replaceTrialOfUpdate(dataDir, { ...taking, timesStarted: 0 });
}

export function closeTrialOfUpdate(dataDir: string): void {
  rmSync(pathOfTrialIn(dataDir), { force: true });
}

export function readTrialOfUpdate(dataDir: string): TrialRead {
  let found: string;
  try {
    found = readFileSync(pathOfTrialIn(dataDir), "utf8");
  } catch (failure) {
    if (isAbsence(failure)) return { kind: "none" };
    throw failure;
  }
  const read = TrialOfUpdateSchema.safeParse(parseJsonOrKeepText(found));
  return read.success ? { kind: "open", trial: read.data } : { kind: "unreadable", found };
}
