import { describe, expect, it } from "vitest";
import { refusedOn } from "../../testing/ladder-end.ts";
import {
  causeOfParkAfter,
  GATE,
  IN_THE_WORK,
  inBoros,
  ONE_TRY,
  policyUnderCommit,
  RULE,
  TWO_TRIES,
  withPartNamed,
} from "../../testing/naming-parts.ts";
import {
  gaveUp,
  noAnalysis,
  ONE_STEP,
  planned,
  plannedAs,
  ran,
  resume,
  saidGoOnAnew,
  saidReplan,
  saidStop,
  start,
  told,
} from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";

const COMMIT = commitNumber(99);
const UNDER_COMMIT = policyUnderCommit(ONE_TRY, COMMIT);
const NAMES_THE_RULE = withPartNamed(gaveUp, RULE);

const notCarriedOut = { type: "ReportEffectFailure", ask: 0, why: "the disk is gone" };

describe("a stream that is parked for its attempts after its analyst was asked", () => {
  it.each([
    ["its analyst says stop", saidStop],
    ["its analyst gives no answer", noAnalysis],
    ["its analyst could not be asked", notCarriedOut],
  ])(
    "says the part named before the question, or the work, and the commit that ran, when %s",
    (_when, last) => {
      const asked = told(UNDER_COMMIT, planned(ONE_TRY), start, NAMES_THE_RULE);
      expect(asked.after).toMatchObject({ status: "analyzing", partOfBoros: RULE });
      const named = told(UNDER_COMMIT, asked.after, last);
      expect(named.events.at(-1)).toMatchObject({
        type: "StreamParked",
        reason: "attempts_exhausted",
        causeLiesIn: inBoros(RULE),
        borosCommit: COMMIT,
      });
      expect(named.after).toMatchObject({ causeLiesIn: inBoros(RULE), borosCommit: COMMIT });
      const unnamed = told(UNDER_COMMIT, planned(ONE_TRY), start, gaveUp, last);
      expect(unnamed.events.at(-1)).toMatchObject({ causeLiesIn: IN_THE_WORK, borosCommit: COMMIT });
    },
  );
});

describe("a part of boros that was named before the analyst was asked at the end of the ladder", () => {
  const spendsItsTries = [
    start,
    withPartNamed(ran, GATE),
    refusedOn("src/a.ts:1 is wrong"),
    start,
    ran,
    refusedOn("src/b.ts:2 is wrong"),
  ];
  const spendsThemAgain = [start, gaveUp, start, gaveUp];

  it("is kept when that analyst says to go on, so that a later park says it", () => {
    const goesOn = [...spendsItsTries, saidGoOnAnew];
    expect(told(TWO_TRIES, planned(TWO_TRIES), ...goesOn).after).toMatchObject({
      status: "ready",
      attempt: 1,
      partOfBoros: GATE,
    });
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...goesOn, ...spendsThemAgain)).toEqual(
      inBoros(GATE),
    );
  });

  it.each([
    ["a person takes the stream up again after a stop", [saidStop, resume]],
    ["that analyst has what is left planned again", [saidReplan, plannedAs(ONE_STEP)]],
  ])("is forgotten when %s, so that a later park lies in the work", (_when, commands) => {
    const goesOn = [...spendsItsTries, ...commands];
    const { after } = told(TWO_TRIES, planned(TWO_TRIES), ...goesOn);
    expect(after.status).toBe("ready");
    expect(after).not.toHaveProperty("partOfBoros", GATE);
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...goesOn, ...spendsThemAgain)).toEqual(
      IN_THE_WORK,
    );
  });
});
