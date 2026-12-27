import type { RunRequest } from "@boros/application";
import { RunObserver } from "../observer.ts";
import type { SessionRef } from "../session-ref.ts";

/** The limits of the runs of the tests: a cost of $2.00 shows how a failure names it. */
export const LIMITS = { costUsd: 2, timeoutMs: 60_000 };

/**
 * The report of a run asked for `model` that saw these messages, started at second 10 and ended at
 * second 14. `before` is the session it picks up.
 */
export function reportOf(
  messages: unknown[],
  before?: SessionRef,
  model?: string,
  access: RunRequest["access"] = "write",
) {
  const observer = new RunObserver(before, 10_000, LIMITS, access, model);
  for (const message of messages) observer.see(message, 10_000);
  return observer.report(14_200);
}
