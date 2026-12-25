import { describe, expect, it } from "vitest";
import { saidWithoutNewPlan } from "./decide-ladder.ts";
import { failureOf } from "./ladder.ts";
import { MAX_SUMMARY_CHARS } from "./plan.ts";

const KEY = ["gh", "p_", "Q7w".repeat(12)].join("");
const STILL_FINDS = "The review still finds problems. The first one: ";
const NO_NEW_PLAN = "A new plan of what was left was asked for, and none came. ";

function wordsBefore(said: string, chars: number): string {
  return `${said}${"w".repeat(chars - said.length - 1)} `;
}

describe("why a stream stopped, when a key stands where it is cut", () => {
  it("leaves out the whole key that a review found, and keeps what comes before it", () => {
    const before = wordsBefore(STILL_FINDS, MAX_SUMMARY_CHARS - 20);
    const problem = `${before.slice(STILL_FINDS.length)}${KEY} is in the code`;
    const finding = { path: "src/a.ts", problem, evidence: "line 3" };

    expect(failureOf({ kind: "review_rejected", findings: [finding] })).toBe(before);
  });

  it("leaves out the whole key that a gate reported, and keeps what comes before it", () => {
    const sentence = "The gate tests failed. It reported: ";
    const before = wordsBefore(sentence, MAX_SUMMARY_CHARS - 20);
    const detail = `${before.slice(sentence.length)}${KEY} was printed`;

    expect(failureOf({ kind: "gate_failed", gate: "tests", detail })).toBe(before);
  });

  it("leaves out the whole key of a failure that no new plan followed", () => {
    const before = wordsBefore(NO_NEW_PLAN, MAX_SUMMARY_CHARS - 20);
    const failure = `${before.slice(NO_NEW_PLAN.length)}${KEY} was printed`;

    expect(saidWithoutNewPlan(failure)).toBe(before);
  });
});
