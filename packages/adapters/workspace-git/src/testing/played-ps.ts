import type { ChildProcess, ExecFileException, ExecFileOptions } from "node:child_process";
import { vi } from "vitest";
import { holdThisProcessPastLimit } from "./hold-this-process.ts";

const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");

const PS = "/bin/ps";
const SHELL = "/bin/sh";

const LIMIT_NO_ANSWER_REACHES_MS = 600_000;

type Answer = (failure: ExecFileException | null, printed: string) => void;

export type PlayedLook = {
  readonly words: string;
  readonly program?: string;
  readonly limitMs?: number;
  readonly holdUntilLastAct?: string;
};

type AskedLook = { readonly args: readonly string[]; readonly options: ExecFileOptions };

let looksToCome: PlayedLook[] = [];
let looksAsked: AskedLook[] = [];

export function playNextLooks(looks: readonly PlayedLook[]): void {
  looksToCome = [...looks];
  looksAsked = [];
}

export function listLooksAsked(): readonly AskedLook[] {
  return looksAsked;
}

export function execFile(
  program: string,
  args: readonly string[],
  options: ExecFileOptions,
  answer: Answer,
): ChildProcess {
  const look = looksToCome.shift();
  if (program !== PS || look === undefined) throw new Error(`No look was played for ${program} ${args}`);
  looksAsked.push({ args, options });
  const { limitMs = LIMIT_NO_ANSWER_REACHES_MS, holdUntilLastAct } = look;
  const played = { ...options, timeout: limitMs, encoding: "utf8" } as const;
  const child = real.execFile(look.program ?? SHELL, ["-c", look.words], played, answer);
  if (holdUntilLastAct !== undefined) holdThisProcessPastLimit(limitMs, holdUntilLastAct);
  return child;
}
