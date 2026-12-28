import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { gatherWorkFromLog } from "../analyzed-work.ts";

const usage = { ...NO_USAGE, turns: 1, costMicroUsd: 1 };
const refusal = { gate: "static", detail: "expected 2, got 3" };
const ran = { step: 0, attempt: 1, usage };

const planned = { type: "StreamPlanned", intent: "Sell", plan: [{ title: "One", instructions: "Do it." }] };
const started = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } };
const succeeded = { type: "RunSucceeded", ...ran, summary: "Done." };
const pastLimit = { type: "RunPastLimit", ...ran, why: "60 minutes.", timeWentTo: "commands" };
const passed = { type: "GatesPassed", purpose: "step" };
const sealed = { type: "StepSealed", step: 0, commit: "a".repeat(40) };
const awaited = { type: "ChecksAwaited", purpose: "change" };
const refusedWhole = { type: "GatesFailed", purpose: "change", ...refusal };
const refusedRepair = { type: "GatesFailed", purpose: "step", gate: "tests", detail: "1 failed" };
const grantedFor = (feedback: object, attempt = 2) => ({
  type: "StepRetryGranted",
  step: 0,
  attempt,
  feedback,
});
const grantedForWhole = grantedFor({ kind: "change_refused", ...refusal });
const sealedAndRefused = [started, succeeded, passed, sealed, awaited, refusedWhole, grantedForWhole];

function workAfter(...bodies: unknown[]) {
  const history = historyOfBodies(
    "stream-1",
    [planned, ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );
  return gatherWorkFromLog(history, new Map());
}

describe("a change that its checks refused as a whole", () => {
  it("is repaired for that refusal, which is told whole once, apart from its round", () => {
    const { repairedFor, refusal: standing, rounds, isWorkInFolder } = workAfter(...sealedAndRefused);
    expect(repairedFor).toEqual({ kind: "change_refused", ...refusal });
    expect(standing).toBeUndefined();
    expect(isWorkInFolder).toBe(false);
    expect(rounds.at(-1)?.lines.at(-1)).toBe(
      "The check static refused the work. What it printed is told below, with what is left.",
    );
  });

  it("is still repaired for it after a repair that a check of this machine refused", () => {
    const again = grantedFor({ kind: "gate_failed", gate: "tests", detail: "1 failed" }, 3);
    const work = workAfter(...sealedAndRefused, started, succeeded, refusedRepair, again);
    expect(work.repairedFor).toEqual({ kind: "change_refused", ...refusal });
    expect(work.refusal).toEqual({ gate: "tests", detail: "1 failed" });
  });

  it("is repaired for the last gates before the trunk that refused it, told whole once and apart from their round", () => {
    const refusedAtEntry = { type: "GatesFailed", purpose: "entry", ...refusal };
    const why = { tier: "T0", because: "Only text.", files: 1, lines: 1 };
    const assessed = { type: "ChangeAssessed", head: "a".repeat(40), ...why };
    const integrated = [started, succeeded, passed, sealed, assessed, { type: "EntryGatesAwaited" }];
    const work = workAfter(...integrated, refusedAtEntry, grantedForWhole);
    expect(work.repairedFor).toEqual({ kind: "change_refused", ...refusal });
    expect(work.judgeOfChange).toBe("entry_gates");
    expect(work.refusal).toBeUndefined();
    expect(work.rounds.at(-1)).toEqual({
      title: "The last gates before the trunk, asked of the whole change",
      lines: ["The check static refused the work. What it printed is told below, with what is left."],
    });
  });

  it("leaves an earlier refusal of the whole change in its round", () => {
    const refusedAgain = [started, succeeded, passed, sealed, awaited, refusedWhole, grantedForWhole];
    const { rounds } = workAfter(...sealedAndRefused, ...refusedAgain);
    expect(rounds.map(({ lines }) => lines.at(-1))).toEqual([
      "The check static refused the work. The end of what it printed:\nexpected 2, got 3",
      "The check static refused the work. What it printed is told below, with what is left.",
    ]);
  });
});

describe("a run that passed its time limit", () => {
  it("leaves its work in the folder", () => {
    const goesOn = grantedFor({ kind: "past_limit", why: "60 minutes.", timeWentTo: "commands" }, 1);
    expect(workAfter(started, pastLimit, goesOn).isWorkInFolder).toBe(true);
  });
});
