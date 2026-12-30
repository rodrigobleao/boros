import { NO_USAGE } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { historyOfBodies, planned } from "./stored.ts";

export const COMMIT_ON_TOP = "b".repeat(40);

const SEALED_COMMIT = "a".repeat(40);
const WHY_IT_ENTERS = { tier: "T0", because: "Only text.", files: 1, lines: 1 };

export const PUT_ON_TOP: readonly object[] = [
  planned(),
  { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
  { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." },
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step: 0, commit: SEALED_COMMIT },
  { type: "ChangeAssessed", head: SEALED_COMMIT, ...WHY_IT_ENTERS },
  { type: "StreamRebased", head: COMMIT_ON_TOP },
];

export const CHECKS_AWAITED_ON_TOP = { type: "ChecksAwaited", purpose: "integration" };
export const LAST_GATES_AWAITED = { type: "EntryGatesAwaited" };

export const UP_TO_BOTH_ROUNDS: readonly object[] = [
  ...PUT_ON_TOP,
  CHECKS_AWAITED_ON_TOP,
  LAST_GATES_AWAITED,
];

function wordsOfSide(purpose: "integration" | "entry", gate: string, detail: string) {
  return {
    refused: { type: "GatesFailed", purpose, gate, detail },
    doubted: { type: "GatesAskedAgain", purpose, gate, detail },
  };
}

export const SAID_BY_CHECKS = {
  ...wordsOfSide("integration", "static", "expected 2, got 3"),
  passed: {
    type: "GatesPassed",
    purpose: "integration",
    commit: COMMIT_ON_TOP,
    gates: ["tests"],
    remote: true,
  },
};

export const SAID_BY_LAST_GATES = {
  ...wordsOfSide("entry", "sandbox", "no sandbox held it"),
  passed: { type: "GatesPassed", purpose: "entry", commit: COMMIT_ON_TOP, gates: ["sandbox"] },
};

export function logOfBodies(...bodies: readonly object[]): StoredEvent[] {
  return historyOfBodies(
    "stream-1",
    bodies.map((body, index) => [index + 1, body] as const),
  );
}

export function logWithBothRounds(...bodies: readonly object[]): StoredEvent[] {
  return logOfBodies(...UP_TO_BOTH_ROUNDS, ...bodies);
}
