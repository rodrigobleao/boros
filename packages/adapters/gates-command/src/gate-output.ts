import { createReadStream, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import {
  cutToFirstLinesOfGate,
  dropPartOfKeyAtEnd,
  dropPartOfKeyAtStart,
  MAX_FIRST_LINES_OF_GATE_CHARS,
  MAX_PART_OF_KEY_CHARS,
  replaceLinesThatHoldKeys,
} from "@boros/application";
import { isAbsence, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";

const MAX_BYTES_OF_A_CHAR = 4;
const PART_OF_OUTPUT_BYTES = (MAX_GATE_DETAIL_CHARS + MAX_PART_OF_KEY_CHARS) * MAX_BYTES_OF_A_CHAR;
const START_OF_OUTPUT_BYTES = (MAX_FIRST_LINES_OF_GATE_CHARS + MAX_PART_OF_KEY_CHARS) * MAX_BYTES_OF_A_CHAR;

export const MAX_REFUSALS_QUOTED = 10;
export const MAX_REFUSAL_QUOTED_CHARS = 500;

const REFUSAL_OF_THE_SYSTEM =
  /operation not permitted|permission denied|read-only file system|\b(?:EPERM|EACCES|EROFS)\b/i;
const MESSAGE_OF_A_SANDBOX_PROGRAM = /\b(?:sandbox-exec|bwrap): |connection blocked by network allowlist/i;

async function readOutputIfThere<Found>(reading: Promise<Found>, nothing: Found): Promise<Found> {
  try {
    return await reading;
  } catch (error) {
    // why: an empty answer would hide that what the gate printed is lost; held by "fails the round when it cannot be read, instead of a failure with nothing to show"
    if (isAbsence(error)) return nothing;
    throw error;
  }
}

function measureOutputBytes(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

export async function endOfOutput(path: string): Promise<string> {
  const start = Math.max(0, measureOutputBytes(path) - PART_OF_OUTPUT_BYTES);
  const printed = await readOutputIfThere(text(createReadStream(path, { start })), "");
  return replaceLinesThatHoldKeys(start === 0 ? printed : dropPartOfKeyAtStart(printed));
}

async function readStartOfOutput(path: string, maxBytes: number): Promise<string> {
  const printed = await readOutputIfThere(text(createReadStream(path, { end: maxBytes - 1 })), "");
  return measureOutputBytes(path) <= maxBytes ? printed : dropPartOfKeyAtEnd(printed);
}

export async function beginningOfOutput(path: string): Promise<string> {
  return replaceLinesThatHoldKeys(await readStartOfOutput(path, PART_OF_OUTPUT_BYTES));
}

export async function firstLinesOfOutput(path: string): Promise<string> {
  return cutToFirstLinesOfGate(await readStartOfOutput(path, START_OF_OUTPUT_BYTES));
}

async function linesThatNameRefusal(path: string): Promise<string[]> {
  const refusals: string[] = [];
  for await (const line of createInterface({ input: createReadStream(path) })) {
    if (refusals.length === MAX_REFUSALS_QUOTED) continue;
    if (REFUSAL_OF_THE_SYSTEM.test(line) || MESSAGE_OF_A_SANDBOX_PROGRAM.test(line))
      refusals.push(replaceLinesThatHoldKeys(line).slice(0, MAX_REFUSAL_QUOTED_CHARS));
  }
  return refusals;
}

export async function refusalsQuotedFromOutput(path: string): Promise<string[]> {
  return readOutputIfThere(linesThatNameRefusal(path), []);
}
