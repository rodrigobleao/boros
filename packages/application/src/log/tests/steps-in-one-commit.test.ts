import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MemoryRepository } from "../../testing/memory-repository.ts";
import { historyOfBodies } from "../../testing/stored.ts";
import { areStepsInOneCommit } from "../steps-in-one-commit.ts";

const START = MemoryRepository.idOf(1);
const NEWER = MemoryRepository.idOf(2);
const NEWEST = MemoryRepository.idOf(3);
const HEAD = MemoryRepository.idOf(9);

const ranOn = (step: number, base?: string) => ({
  type: "RunSucceeded",
  step,
  attempt: 1,
  usage: NO_USAGE,
  summary: "done",
  ...(base === undefined ? {} : { base }),
});
const sealed = (step: number) => ({ type: "StepSealed", step, commit: HEAD });
const rebased = (onto?: string) => ({
  type: "StreamRebased",
  head: HEAD,
  ...(onto === undefined ? {} : { onto }),
});
const replannedFrom = (step: number) => ({
  type: "StreamReplanned",
  step,
  steps: [{ title: "Add the page", instructions: "Show the books." }],
  assumptions: [],
  usage: NO_USAGE,
});

const twoStepsOn = (base?: string) => [ranOn(0, base), sealed(0), ranOn(1, base), sealed(1)];
const isOneCommitAfter = (...bodies: unknown[]) =>
  areStepsInOneCommit(
    historyOfBodies(
      "stream-1",
      bodies.map((body, index) => [index + 1, body] as const),
    ),
  );

describe("whether the steps of a stream became one commit, as its log says", () => {
  it.each<[string, boolean, unknown[]]>([
    ["no run ended", false, []],
    ["every run ended on the trunk of the start", false, [...twoStepsOn(START), ranOn(1, START), sealed(1)]],
    ["the last run ended on a newer trunk", true, [...twoStepsOn(START), ranOn(1, NEWER)]],
    [
      "that work was sealed and repaired since",
      true,
      [...twoStepsOn(START), ranOn(1, NEWER), sealed(1), ranOn(1, NEWER), sealed(1)],
    ],
    [
      "a rebase put each commit on the newer trunk",
      false,
      [...twoStepsOn(START), rebased(NEWER), ranOn(1, NEWER)],
    ],
    [
      "the trunk moved once more after a rebase",
      true,
      [...twoStepsOn(START), rebased(NEWER), ranOn(1, NEWEST)],
    ],
    ["a rebase does not say onto which commit", false, [...twoStepsOn(START), rebased(), ranOn(1, NEWER)]],
    ["the runs before say no base", false, [...twoStepsOn(), ranOn(1, NEWER)]],
    ["the last run says no base", false, [...twoStepsOn(START), ranOn(1)]],
    [
      "new steps were planned on top of it",
      false,
      [...twoStepsOn(START), ranOn(1, NEWER), sealed(1), replannedFrom(1), ranOn(1, NEWER), sealed(1)],
    ],
    ["the plan has one step", false, [ranOn(0, START), sealed(0), ranOn(0, NEWER), sealed(0)]],
  ])("when %s: %s", (_when, isOneCommit, bodies) => {
    expect(isOneCommitAfter(...bodies)).toBe(isOneCommit);
  });
});
