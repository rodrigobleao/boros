import type { ChildProcess, ExecFileException, ExecFileOptions } from "node:child_process";
import { vi } from "vitest";

const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");

type Answer = (failure: ExecFileException | null, printed: string, said: string) => void;

const PLAYED = {
  cut: { failure: null, said: "", killed: true, stdout: { readableEnded: false } },
  failed: {
    failure: Object.assign(new Error("Command failed"), { code: 128 }),
    said: "fatal: played by the test\n",
    killed: false,
    stdout: null,
  },
} as const;

let played: { readonly words: string; readonly how: keyof typeof PLAYED } | undefined;

export function playGitAsked(words: string, how: keyof typeof PLAYED): void {
  played = { words, how };
}

export function letRealGitAnswer(): void {
  played = undefined;
}

export function execFile(
  program: string,
  args: readonly string[],
  options: ExecFileOptions,
  answer: Answer,
): Pick<ChildProcess, "pid" | "killed"> {
  if (played === undefined || !args.join(" ").endsWith(` ${played.words}`)) {
    return real.execFile(program, args, { ...options, encoding: "utf8" }, answer);
  }
  const { failure, said, killed, stdout } = PLAYED[played.how];
  setImmediate(() => answer(failure, "", said));
  return Object.assign({ pid: 4300, killed }, { stdout });
}
