import { rmSync } from "node:fs";
import { join } from "node:path";
import { saidBy } from "@boros/application";
import { readJson, writeWhole } from "@boros/jobs";
import { SessionRefSchema } from "@boros/kernel";
import { SESSION_FILE } from "./constants.ts";

export function keepSessionInFolder(dir: string, session: string): void {
  try {
    writeWhole(join(dir, SESSION_FILE), session);
  } catch (failure) {
    process.stderr.write(`The session of the run was not kept in its folder: ${saidBy(failure)}\n`);
  }
}

export function forgetSessionKeptInFolder(dir: string): void {
  rmSync(join(dir, SESSION_FILE), { force: true });
}

export function findSessionKeptInFolder(dir: string): string | undefined {
  try {
    return SessionRefSchema.safeParse(readJson(join(dir, SESSION_FILE))).data;
  } catch (failure) {
    if (failure instanceof SyntaxError) return undefined;
    throw failure;
  }
}
