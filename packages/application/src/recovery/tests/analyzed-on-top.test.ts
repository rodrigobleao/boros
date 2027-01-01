import type { StepFailure } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { CHECKS_AWAITED_ON_TOP, logOfBodies, PUT_ON_TOP } from "../../testing/both-rounds.ts";
import { gatherWorkFromLog } from "../analyzed-work.ts";

const CLASH: StepFailure = { kind: "conflict", clashing: { count: 1, paths: ["src/a.ts"] } };

describe("the work of a stream that clashed while it was judged on top of another, for its analyst", () => {
  it.each([
    ["the gates of this machine", []],
    ["the checks at the remote", [CHECKS_AWAITED_ON_TOP]],
  ])("is read from its log with the clash as why it is repaired, when it waited for %s", (_what, waits) => {
    const work = gatherWorkFromLog(logOfBodies(...PUT_ON_TOP, ...waits), new Map(), CLASH);
    expect(work.repairedFor).toEqual(CLASH);
    expect(work.isWorkInFolder).toBe(false);
  });
});
