import type { ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { REAP_POLL_MS } from "./constants.ts";
import { lookUntilAnswered } from "./looks-again.ts";
import {
  describeStartNotYetKept,
  type ExitHeard,
  endOfOutputOfStart,
  keepLostStartOnce,
  keepStartLeftBehind,
} from "./lost-starts.ts";
import { startOf } from "./process-table.ts";

type StateOfStart =
  | { readonly kind: "in_folder" }
  | { readonly kind: "left_behind"; readonly outputEnd: string | undefined }
  | { readonly kind: "exited"; readonly heard: ExitHeard };

type StartOfThisBoros = { readonly pid: number; state: StateOfStart };

const startsOfThisBoros = new Map<string, StartOfThisBoros>();

function describeExit(code: number | null, signal: string | null): ExitHeard {
  return code === null ? { kind: "signal", signal: String(signal) } : { kind: "exit_code", exitCode: code };
}

function keepStartThatExited(dir: string, start: string, state: StateOfStart, heard: ExitHeard): void {
  if (state.kind === "left_behind") {
    keepStartLeftBehind(dir, start, heard, state.outputEnd);
    return;
  }
  const lost = describeStartNotYetKept(dir, start, heard);
  if (lost !== undefined) keepLostStartOnce(dir, lost);
}

export function listenForExitOfStart(dir: string, start: string, child: ChildProcess): void {
  if (child.pid === undefined) return;
  const known: StartOfThisBoros = { pid: child.pid, state: { kind: "in_folder" } };
  startsOfThisBoros.set(start, known);
  child.once("exit", (code, signal) => {
    const heard = describeExit(code, signal);
    try {
      keepStartThatExited(dir, start, known.state, heard);
      startsOfThisBoros.delete(start);
    } catch {
      known.state = { kind: "exited", heard };
    }
  });
}

export function leaveStartBehind(dir: string, start: string): void {
  const known = startsOfThisBoros.get(start);
  if (known?.state.kind !== "in_folder") return;
  known.state = { kind: "left_behind", outputEnd: endOfOutputOfStart(dir, start) };
}

type StartThatIsOver = { readonly heard?: ExitHeard };

async function lookUntilExitIsHeard(start: string): Promise<StartThatIsOver | undefined> {
  for (;;) {
    const known = startsOfThisBoros.get(start);
    if (known === undefined) return {};
    if (known.state.kind === "exited") return { heard: known.state.heard };
    if (known.state.kind === "left_behind" || (await startOf(known.pid)) !== undefined) return undefined;
    await sleep(REAP_POLL_MS);
  }
}

export function waitToHearExit(start: string): Promise<StartThatIsOver | undefined> {
  return lookUntilAnswered(() => lookUntilExitIsHeard(start));
}

export async function keepStartThatWasLost(dir: string, start: string): Promise<void> {
  const over = await waitToHearExit(start);
  const lost = over && describeStartNotYetKept(dir, start, over.heard);
  if (lost !== undefined) keepLostStartOnce(dir, lost);
}
