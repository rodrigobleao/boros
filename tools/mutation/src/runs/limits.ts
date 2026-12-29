import { MIN_RUN_TIMEOUT_MS, PLAIN_RUN_TIMEOUT_MS, TIMEOUT_FACTOR } from "../constants.ts";
import type { Passing } from "./outcome.ts";
import type { Limits } from "./tests.ts";

export type Patience = { readonly leastMs: number; readonly times: number };

export const PATIENCE_WITH_WRONG_CHANGES: Patience = { leastMs: MIN_RUN_TIMEOUT_MS, times: TIMEOUT_FACTOR };

export const LIMITS_ON_CODE_AS_IT_IS: Limits = {
  kind: "whole run",
  timeoutMs: PLAIN_RUN_TIMEOUT_MS,
  workers: 1,
};

function limitFromUsualTime(usualMs: number, { leastMs, times }: Patience): number {
  return Math.max(leastMs, usualMs * times);
}

export function limitsOnWrongChange(
  tests: readonly Pick<Passing, "file" | "ms">[],
  workers: number,
  patience: Patience,
): Limits {
  const usualMsOfAll = tests.reduce((sum, { ms }) => sum + ms, 0);
  return {
    kind: "each file",
    timeoutMsOfFile: new Map(tests.map(({ file, ms }) => [file, limitFromUsualTime(ms, patience)])),
    quietMs: limitFromUsualTime(usualMsOfAll, patience),
    workers,
  };
}
