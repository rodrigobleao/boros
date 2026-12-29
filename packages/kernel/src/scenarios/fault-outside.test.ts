import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EffectSchema } from "../effects/effects.ts";
import { MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { cancel, effectsOfTurn, gaveUp, planned, ran, resume, start, told } from "../testing/telling.ts";
import { instantAt, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const WHY = "Every program ends with exit code 134 before it prints anything.";
const blockedOutside = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "blocked_outside", why: WHY },
  usage: { ...NO_USAGE, turns: 12 },
};
const noTurn = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: "The session could not start." },
  usage: NO_USAGE,
};
const postponed = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(9), why: "out of quota" },
  usage: NO_USAGE,
};
const setupCouldNotRun = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "setup_could_not_run", gate: "install", detail: "It printed nothing." },
  usage: NO_USAGE,
};

describe("what a run said that stops it outside its folder", () => {
  const goingOn = told(TEST_POLICY, planned(), start, blockedOutside, resume, start).after;
  const cutShort = [cancel, { ...gaveUp, session: "cut-short" }, resume];

  it("is known only while the stream waits for a run of the step, for its analyst before it, or has one under way", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          const at = "at" in after ? after.at : after;
          if ("faultOutside" in at && at.faultOutside !== undefined)
            expect(["ready", "analyzing", "running"]).toContain(at.status);
        }
      }),
    );
  });

  it.each([
    { end: "was put off", report: postponed },
    { end: "had no turn", report: noTurn },
    { end: "had a setup that could not run", report: setupCouldNotRun },
  ])(
    "is handed to the next run when the one taken up $end, since that one finished nothing",
    ({ report }) => {
      const { after } = told(TEST_POLICY, goingOn, report);
      expect("at" in after ? after.at : after).toMatchObject({ status: "ready", faultOutside: WHY });
    },
  );

  it("is handed on with the news that the run taken up was cut short, when it was", () => {
    const again = told(TEST_POLICY, goingOn, ...cutShort, start);
    expect(effectsOfTurn(again)[0]).toHaveProperty("continues", {
      interrupted: true,
      faultOutside: WHY,
      session: "cut-short",
    });
  });

  it("is forgotten once a run of the step finished, whether it did the work or gave up", () => {
    expect(told(TEST_POLICY, goingOn, ran).after).toMatchObject({
      status: "verifying",
      faultOutside: undefined,
    });
    const retry = told(TEST_POLICY, goingOn, gaveUp, start);
    expect(effectsOfTurn(retry)[0]).toMatchObject({ kind: "ExecuteRun", attempt: 2 });
    expect(effectsOfTurn(retry)[0]).not.toHaveProperty("continues.faultOutside");
  });

  it("is held by the request of the run to the length of a summary", () => {
    const [run] = effectsOfTurn(told(TEST_POLICY, goingOn, noTurn, start));
    const isRead = (length: number) =>
      EffectSchema.safeParse({ ...run, continues: { interrupted: false, faultOutside: "x".repeat(length) } })
        .success;
    expect(isRead(MAX_SUMMARY_CHARS)).toBe(true);
    expect(isRead(MAX_SUMMARY_CHARS + 1)).toBe(false);
  });
});
