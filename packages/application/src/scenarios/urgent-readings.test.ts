import { InstantSchema, MS_PER_MINUTE, NO_USAGE, SessionRefSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nameSessionCutShort } from "../agent/ask-runtime.ts";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { testApplication } from "../testing/fakes.ts";
import {
  ANALYSIS,
  DIAGNOSIS,
  PLANNING,
  REPLANNING,
  REVIEW,
  requestsFor,
} from "../testing/invalid-requests.ts";
import { letWorkSettle, statusOf, stream, tell, until } from "../testing/requests.ts";
import { givePlace, holdFirstSession, placeGivenIn } from "../testing/sessions-at-work.ts";

const READINGS = [PLANNING, DIAGNOSIS, REPLANNING, ANALYSIS, REVIEW] as const;

describe.each(READINGS)("a $work that is ended for its place", (reading) => {
  const benchOfReading = async (listens: boolean) => {
    const app = testApplication({ policy: reading.policy });
    app.world.listens = listens;
    const session = holdFirstSession(app.world, reading.purpose);
    await reading.start(app);
    const working = runUntilIdle(app);
    await until(session.isAtWork);
    const ofReading = () => requestsFor(app.world).filter(({ purpose }) => purpose === reading.purpose);
    return { app, working, ofReading };
  };

  it("goes on in the session it left, at the same attempt", async () => {
    const { app, working, ofReading } = await benchOfReading(true);
    await givePlace(app);
    await working;
    const [cut, goesOn, ...others] = ofReading();
    expect(others).toEqual([]);
    expect(goesOn).toMatchObject({ attempt: cut?.attempt, session: `session-of-${cut?.run.id}` });
    expect(await placeGivenIn(app)).toMatchObject({ session: `session-of-${cut?.run.id}` });
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("starts a new session when the one it left gave no report", async () => {
    const { app, working, ofReading } = await benchOfReading(false);
    await givePlace(app);
    await working;
    expect(ofReading().map(({ session }) => session)).toEqual([undefined, undefined]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("starts a new session when it was cancelled and is taken up again", async () => {
    const { app, working, ofReading } = await benchOfReading(true);
    await tell(app, stream, { type: "CancelStream", why: "Not now." });
    await working;
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    await letWorkSettle();
    const [cut, goesOn] = ofReading();
    expect(goesOn?.run).not.toEqual(cut?.run);
    expect(goesOn?.session).toBeUndefined();
    expect(goesOn?.brief.followUp).toBeUndefined();
  });
});

describe("a review that its runtime put off", () => {
  it("starts a new session at its next try, as it did before there was urgency", async () => {
    const clock = handClock();
    const app = testApplication({ policy: REVIEW.policy, clock });
    const until = InstantSchema.parse(clock.now() + MS_PER_MINUTE);
    const endings = [{ kind: "postponed", why: "Out of quota.", until } as const];
    app.world.onReview = () => endings.shift() ?? { verdict: "approve", findings: [] };
    await REVIEW.start(app);
    await runUntilIdle(app);
    clock.advance(MS_PER_MINUTE);
    await runUntilIdle(app);
    const reviews = app.world.requests.filter(({ purpose }) => purpose === "review");
    expect(reviews.map(({ session }) => session)).toEqual([undefined, undefined]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("the session that a report names as cut short", () => {
  it("is the one of a session that failed, and is left out when the runtime named none", () => {
    const session = SessionRefSchema.parse("session-1");
    const ending = { kind: "failed", why: "The run was stopped." } as const;
    expect(nameSessionCutShort({ ending, usage: NO_USAGE, session })).toStrictEqual({ session });
    expect(nameSessionCutShort({ ending, usage: NO_USAGE })).toStrictEqual({});
  });
});
