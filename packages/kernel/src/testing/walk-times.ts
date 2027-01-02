import { MAX_GATE_NAME_CHARS } from "../plan/plan.ts";
import { type GateTime, MAX_TIMED_COMMANDS } from "../plan/run.ts";
import type { StreamCommand } from "../state/commands.ts";
import { mendWentWholeAt } from "./walk-mends.ts";

export type JudgedBy = "gates" | "checks" | "entry";

export function timesAt(turn: number, judgedBy: JudgedBy): { times?: GateTime[] } {
  if (judgedBy === "checks" || turn % 4 < 2) return {};
  const types = { gate: "types", tookMs: 0, limitMs: 60_000 };
  return { times: turn % 3 === 0 ? [types] : [types, { gate: "tests", tookMs: turn, limitMs: 180_000 }] };
}

export function localGatesPassedAt(turn: number, ask: number): StreamCommand {
  return { type: "ReportLocalGatesPassed", ask, ...mendWentWholeAt(turn), ...timesAt(turn, "gates") };
}

export function fullTimes({ times }: { readonly times?: readonly GateTime[] | undefined }): {
  times?: GateTime[];
} {
  if (times === undefined) return {};
  const longest = Number.MAX_SAFE_INTEGER;
  return {
    times: Array.from({ length: MAX_TIMED_COMMANDS }, (_, index) => ({
      gate: `gate-${index}`.padEnd(MAX_GATE_NAME_CHARS, "x"),
      tookMs: longest,
      limitMs: longest,
    })),
  };
}
