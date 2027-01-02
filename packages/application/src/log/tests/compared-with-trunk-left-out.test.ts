import { ABSENT, CommitIdSchema, evolve, StreamEventSchema, StreamIdSchema } from "@boros/kernel";
import { plan as anyPlan, policy as anyPolicy, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isFirstWaitForBranchCommit, lastCommitOfBranch } from "../../gates/sealed-commit.ts";
import { reportOf } from "../../reports/report.ts";
import { historyOfBodies, planned } from "../../testing/stored.ts";
import { leaveOutEventsBesideWork } from "../events-left-out.ts";
import * as readings from "../history.ts";

const BOOKS = StreamIdSchema.parse("books");
const SEALED = CommitIdSchema.parse("a".repeat(40));
const COMPARED = StreamEventSchema.parse({
  type: "TrunkCompared",
  from: "b".repeat(40),
  to: "c".repeat(40),
  entries: [{ commit: "c".repeat(40), title: "feat: books are lent", paths: ["src/books.ts"] }],
});
const sealed = { type: "StepSealed", step: 0, commit: SEALED };
const awaited = { type: "ChecksAwaited", purpose: "change" };

const oneByOne = (...bodies: unknown[]) =>
  historyOfBodies(
    BOOKS,
    bodies.map((body, index): [number, unknown] => [index + 1, body]),
  );

describe("what is read of a stream that was compared with the trunk", () => {
  it("is the same as without that event, wherever the stream takes it", async () => {
    const lives = fc.tuple(anyPlan, anyPolicy, fc.array(fc.nat(), { maxLength: 60 }));
    let compared = 0;
    await fc.assert(
      fc.property(lives, ([steps, limits, picks]) => {
        let state = ABSENT;
        const told = walk(steps, limits, picks, true)
          .flatMap(({ events }) => events)
          .filter(({ type }) => type !== "TrunkCompared")
          .flatMap((body) => {
            state = evolve(state, body);
            return evolve(state, COMPARED).status === "inconsistent" ? [body] : [body, COMPARED];
          });
        const history = oneByOne(...told);
        const without = history.filter(({ body }) => body.type !== "TrunkCompared");
        compared += history.length - without.length;
        expect(leaveOutEventsBesideWork(history)).toEqual(leaveOutEventsBesideWork(without));
        for (const read of [readings.lastEndOf, readings.stoppedOf, readings.usageOf, readings.lastFindings])
          expect(read(history)).toEqual(read(without));
        expect(readings.sessionsInPlace(history)).toEqual(readings.sessionsInPlace(without));
        expect(reportOf([history])).toEqual(reportOf([without]));
      }),
    );
    expect(compared).toBeGreaterThan(0);
  });

  it("is that it waits for the checks of its sealed commit for the first time, and for the second", () => {
    const isFirstWait = (...bodies: unknown[]) =>
      isFirstWaitForBranchCommit(oneByOne(planned(), ...bodies), SEALED);
    expect(isFirstWait(sealed, awaited, COMPARED)).toBe(true);
    expect(isFirstWait(sealed, awaited, COMPARED, awaited)).toBe(false);
    expect(lastCommitOfBranch(oneByOne(planned(), sealed, COMPARED))).toBe(SEALED);
  });
});
