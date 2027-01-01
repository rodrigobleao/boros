import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "@boros/jobs";
import { type CommitId, CommitIdSchema, isAbsence } from "@boros/kernel";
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

const VerdictToGiveUpSchema = z.object({ why: z.string().min(1), ofStore: z.string().optional() }).readonly();
export type VerdictToGiveUp = z.infer<typeof VerdictToGiveUpSchema>;

const TrialOfUpdateSchema = z
  .object({
    folder: z.string().min(1),
    left: CommitIdSchema,
    taken: CommitIdSchema,
    limits: LimitsOfTrialSchema,
    tablesOfLeft: z.number().int().positive().optional(),
    judgeBegan: z.literal(true).optional(),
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
  taking: Required<Pick<TrialOfUpdate, "folder" | "left" | "taken" | "limits" | "tablesOfLeft">>,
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

function findOpenTrialOf(taken: CommitId, dataDir: string): TrialOfUpdate | undefined {
  const read = readTrialOfUpdate(dataDir);
  return read.kind === "open" && read.trial.taken === taken ? read.trial : undefined;
}

export function changeOpenTrialOf(
  taken: CommitId,
  dataDir: string,
  change: (trial: TrialOfUpdate) => TrialOfUpdate,
): TrialOfUpdate | undefined {
  const trial = findOpenTrialOf(taken, dataDir);
  if (trial === undefined) return undefined;
  const changed = change(trial);
  replaceTrialOfUpdate(dataDir, changed);
  return changed;
}

export function closeOpenTrialOf(taken: CommitId, dataDir: string): void {
  if (findOpenTrialOf(taken, dataDir) !== undefined) closeTrialOfUpdate(dataDir);
}

export function removeTrialWhateverItHolds(dataDir: string): void {
  rmSync(pathOfTrialIn(dataDir), { recursive: true, force: true });
}
