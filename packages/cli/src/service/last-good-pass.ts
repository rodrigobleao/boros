import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Application, type Passes, saidBy, subjectThatMayWorkAgain } from "@boros/application";
import { writeWhole } from "@boros/jobs";
import { type Instant, InstantSchema, isAbsence, MS_PER_SECOND } from "@boros/kernel";
import { z } from "zod";
import { LAST_GOOD_PASS_FILE } from "../constants.ts";
import { parseJsonOrKeepText } from "../updates/update-rehearsal.ts";

// why: passes may come many times a second, and each write waits for the disk; held by "is written once for two passes close together, and again once the pause has passed"
export const PAUSE_BETWEEN_KEPT_PASSES_MS = 5 * MS_PER_SECOND;

const NEVER = Number.NEGATIVE_INFINITY;

const SUBJECT_OF_LAST_GOOD_PASS = subjectThatMayWorkAgain("the file of the last pass that ended well");

const LastGoodPassSchema = z.object({ endedWellAt: InstantSchema }).readonly();

export type LastGoodPassRead =
  | { readonly kind: "ended"; readonly endedWellAt: Instant }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable"; readonly why: string };

export function keepWhenLastPassEndedWell(
  passes: Passes,
  { clock, troubles }: Pick<Application, "clock" | "troubles">,
  dataDir: string,
): Passes {
  let lastKeptAtMs: number = NEVER;
  const isKeptJustBefore = (now: Instant) => Math.abs(now - lastKeptAtMs) < PAUSE_BETWEEN_KEPT_PASSES_MS;
  const writeLastGoodPassFile = (endedWellAt: Instant) => {
    const wrong: string[] = [];
    try {
      writeWhole(join(dataDir, LAST_GOOD_PASS_FILE), { endedWellAt });
      lastKeptAtMs = endedWellAt;
    } catch (failure) {
      wrong.push(
        `When the last pass of the work ended well could not be written, and is tried again when the next one does: ${saidBy(failure)}`,
      );
    }
    troubles.tell(SUBJECT_OF_LAST_GOOD_PASS, wrong);
  };
  return {
    ...passes,
    ended: (end) => {
      passes.ended(end);
      if (end !== "well") return;
      const now = clock.now();
      if (!isKeptJustBefore(now)) writeLastGoodPassFile(now);
    },
  };
}

export function readWhenLastPassEndedWell(dataDir: string): LastGoodPassRead {
  const path = join(dataDir, LAST_GOOD_PASS_FILE);
  let text: string;
  try {
    text = readFileSync(path).toString();
  } catch (failure) {
    if (isAbsence(failure)) return { kind: "none" };
    return { kind: "unreadable", why: `The file ${path} cannot be read: ${saidBy(failure)}` };
  }
  const read = LastGoodPassSchema.safeParse(parseJsonOrKeepText(text));
  if (!read.success) return { kind: "unreadable", why: `The file ${path} holds no instant of a pass.` };
  return { kind: "ended", endedWellAt: read.data.endedWellAt };
}
