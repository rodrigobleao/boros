import { ID_MAX_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  fittedInterviewAnswerFrom,
  givenInterviewAnswer,
  givenInterviewImprovement,
  givenInterviewUnit,
} from "../../testing/interviews.ts";
import { interviewAnswerEntry, interviewIn, keepInterviewEntries } from "../../testing/kept-interviews.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { checkInterviewAnswer } from "../interview-checks.ts";
import { InterviewIdSchema } from "../interview-home.ts";

describe("the id of an interview", () => {
  it.each([
    ["no character", "", false],
    ["one character", "a", true],
    ["as many characters as an id may have", "a".repeat(ID_MAX_CHARS), true],
    ["one character more than that", "a".repeat(ID_MAX_CHARS + 1), false],
  ])("may have %s: %j is an id, %s", (_, id, isId) => {
    expect(InterviewIdSchema.safeParse(id).success).toBe(isId);
  });
});

describe("the route and the expected cost of an answer that is kept", () => {
  it("are read back as they were kept, and the cost may be missing", async () => {
    const whole = interviewAnswerEntry();
    const store = new MemoryStore();
    await keepInterviewEntries(store, whole);
    expect(await interviewIn(store)).toMatchObject({
      answer: {
        route: { runtime: "fake", model: "the-interviewer", effort: "high", variant: "careful" },
        expectedCost: { costMicroUsd: 21_000_000, mergedStreams: 7 },
      },
    });

    const { expectedCost, ...withoutCost } = whole;
    const other = new MemoryStore();
    await keepInterviewEntries(other, withoutCost);
    const read = await interviewIn(other);
    expect(expectedCost).toBeDefined();
    expect(read).toMatchObject({ kind: "readable" });
    expect(read).not.toHaveProperty("answer.expectedCost");
  });

  it("make the answer one that cannot be read when they are no route or no cost", async () => {
    const noRoute = interviewAnswerEntry({ route: { runtime: "" } });
    const noCost = interviewAnswerEntry({ expectedCost: { costMicroUsd: Number.NaN, mergedStreams: 7 } });
    for (const entry of [noRoute, noCost]) {
      const store = new MemoryStore();
      await keepInterviewEntries(store, entry);
      expect(await interviewIn(store)).toEqual({ kind: "unreadable", runs: [] });
    }
  });
});

describe("an answer as its check gave it", () => {
  it("is read back from its home as the check gave it, with its marks", async () => {
    const checked = checkInterviewAnswer({
      answer: fittedInterviewAnswerFrom(
        givenInterviewAnswer({
          improvements: [givenInterviewImprovement({ unit: "export-orders" })],
          units: [givenInterviewUnit({ holds: ["b1", "d1"] })],
        }),
      ),
      streams: [],
      files: new Map(),
    });
    if (checked.kind === "refused") throw new Error(checked.why);
    expect(checked.pointsWithSourceNotFound).toEqual(["d1"]);
    const store = new MemoryStore();
    await keepInterviewEntries(store, interviewAnswerEntry({ checked }));
    expect(await interviewIn(store)).toMatchObject({ kind: "readable", answer: { checked } });
  });
});
