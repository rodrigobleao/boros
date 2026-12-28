import { chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { GateOfRound, GateRequest, GateSpec } from "@boros/application";
import { type ExecResult, ExecResultSchema, foldersIn, RESULT_FILE } from "@boros/jobs";
import { isAbsence } from "@boros/kernel";

export const ASKED_FILE = "asked.json";

const OWNER_MAY_ALL_MODE = 0o700;

export function nameFolderOfGate(position: number, gate: GateSpec): string {
  return `${position}-${gate.name.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`;
}

export function nameFolderOfProbe(folderOfGate: string): string {
  return `probe-of-${folderOfGate}`;
}

export function writeWhatGateIsAsked(gate: GateOfRound, request: GateRequest): string {
  const asked = [gate.command, gate.timeoutMs, request.environment, request.inContainer?.container];
  return JSON.stringify(gate.unheld ? [...asked, { unheld: true }] : asked);
}

export function letOwnerRemoveFolder(folder: string): void {
  chmodSync(folder, OWNER_MAY_ALL_MODE);
  for (const name of foldersIn(folder)) letOwnerRemoveFolder(join(folder, name));
}

export function foldersOfUnheldGate(folderOfGate: string): {
  readonly HOME: string;
  readonly TMPDIR: string;
} {
  return { HOME: join(folderOfGate, "home"), TMPDIR: join(folderOfGate, "tmp") };
}

export function makeFoldersOfUnheldGate(folderOfGate: string): void {
  letOwnerRemoveFolder(folderOfGate);
  for (const folder of Object.values(foldersOfUnheldGate(folderOfGate))) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { mode: OWNER_MAY_ALL_MODE });
  }
}

export function readTextIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    // why: a file that cannot be read would be taken for another question, and the answer of the gate thrown away; held by "fails the round when it cannot be read, and does not run the gate again"
    if (isAbsence(error)) return undefined;
    throw error;
  }
}

function resultLeftInFolder(folder: string): ExecResult | undefined {
  const written = readTextIfThere(join(folder, RESULT_FILE));
  if (written === undefined) return undefined;
  try {
    return ExecResultSchema.parse(JSON.parse(written));
  } catch (cause) {
    throw new Error(`The gate of ${folder} left a result that cannot be read.`, { cause });
  }
}

export function didGatePass(result: ExecResult): boolean {
  return result.exitCode === 0 && !result.timedOut;
}

export type FailedGate = { readonly gate: GateOfRound; readonly name: string; readonly result: ExecResult };

export function findFailedGate(folderOfRound: string, request: GateRequest): FailedGate | undefined {
  for (const [index, gate] of request.gates.entries()) {
    const name = nameFolderOfGate(index + 1, gate);
    const folder = join(folderOfRound, name);
    if (readTextIfThere(join(folder, ASKED_FILE)) !== writeWhatGateIsAsked(gate, request)) return undefined;
    const result = resultLeftInFolder(folder);
    if (result === undefined) return undefined;
    if (!didGatePass(result)) return { gate, name, result };
  }
  return undefined;
}
