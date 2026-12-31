import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { saidBy } from "@boros/application";
import { writeWhole } from "@boros/jobs";
import { CommitIdSchema, InstantSchema, isAbsence } from "@boros/kernel";
import { z } from "zod";
import { UNPROVEN_VERSION_FILE } from "../constants.ts";
import { parseJsonOrKeepText } from "./update-rehearsal.ts";

const UnprovenVersionSchema = z
  .object({
    commit: CommitIdSchema,
    why: z.string(),
    whyNotPutBack: z.string(),
    since: InstantSchema,
  })
  .readonly();
export type UnprovenVersion = z.infer<typeof UnprovenVersionSchema>;

export type UnprovenVersionRead =
  | { readonly kind: "none" }
  | { readonly kind: "kept"; readonly unproven: UnprovenVersion }
  | { readonly kind: "unreadable"; readonly why: string };

function pathOfUnprovenVersionIn(dataDir: string): string {
  return join(dataDir, UNPROVEN_VERSION_FILE);
}

export function keepUnprovenVersion(dataDir: string, unproven: UnprovenVersion): void {
  writeWhole(pathOfUnprovenVersionIn(dataDir), unproven);
}

export function keepUnprovenVersionOrDescribeFailure(dataDir: string, unproven: UnprovenVersion): string {
  try {
    keepUnprovenVersion(dataDir, unproven);
    return "";
  } catch (failure) {
    return `; that it did not prove itself could not be kept in the data folder: ${saidBy(failure)}`;
  }
}

export function forgetUnprovenVersion(dataDir: string): void {
  rmSync(pathOfUnprovenVersionIn(dataDir), { force: true });
}

export function forgetReplacedVersionOrDescribeFailure(dataDir: string): string {
  try {
    forgetUnprovenVersion(dataDir);
    return "";
  } catch (failure) {
    return `; the mark of an earlier version that did not prove itself could not be cleared, and says nothing of this one: ${saidBy(failure)}`;
  }
}

export function readUnprovenVersion(dataDir: string): UnprovenVersionRead {
  const path = pathOfUnprovenVersionIn(dataDir);
  let text: string;
  try {
    text = readFileSync(path).toString();
  } catch (failure) {
    if (isAbsence(failure)) return { kind: "none" };
    return { kind: "unreadable", why: `The file ${path} cannot be read: ${saidBy(failure)}` };
  }
  const read = UnprovenVersionSchema.safeParse(parseJsonOrKeepText(text));
  if (!read.success)
    return { kind: "unreadable", why: `The file ${path} names no version that did not prove itself.` };
  return { kind: "kept", unproven: read.data };
}
