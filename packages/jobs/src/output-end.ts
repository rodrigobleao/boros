import { closeSync, readSync, statSync } from "node:fs";
import { LONGEST_OUTPUT_END_BYTES } from "./constants.ts";
import { openForOwnerOnly } from "./job-files.ts";

const FIRST_BYTE_INSIDE_CHARACTER = 0x80;
const FIRST_BYTE_AFTER_THOSE_INSIDE = 0xc0;

export function countBytesOfFile(path: string): number | undefined {
  return statSync(path, { throwIfNoEntry: false })?.size;
}

function startsCharacter(byte: number): boolean {
  return byte < FIRST_BYTE_INSIDE_CHARACTER || byte >= FIRST_BYTE_AFTER_THOSE_INSIDE;
}

function readBytesFrom(path: string, firstByte: number, length: number): Buffer {
  const file = openForOwnerOnly("r", path);
  try {
    const bytes = Buffer.alloc(length);
    return bytes.subarray(0, readSync(file, bytes, 0, length, firstByte));
  } finally {
    closeSync(file);
  }
}

export function readEndOfOutput(path: string, startsAtByte: number): string | undefined {
  const size = countBytesOfFile(path);
  if (size === undefined) return undefined;
  const length = Math.min(Math.max(size - startsAtByte, 0), LONGEST_OUTPUT_END_BYTES);
  const end = readBytesFrom(path, size - length, length);
  return end.subarray(end.findIndex(startsCharacter)).toString("utf8");
}
