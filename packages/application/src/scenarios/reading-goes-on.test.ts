import { NO_USAGE, SessionRefSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "../agent/run-contract.ts";
import { handleCommand } from "../log/handle-command.ts";
import { runUntilIdle } from "../service/run.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  ANALYSIS,
  DIAGNOSIS,
  PLANNING,
  REPLANNING,
  REVIEW,
  requestsFor,
} from "../testing/invalid-requests.ts";
import { POLICY_OF_SHORT_LADDER } from "../testing/ladder-end.ts";
import { fromOwner, historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const CUT_SHORT = SessionRefSchema.parse("cut-short");
const TOLD_TO_GO_ON =
  "Your session was cut short to make room for other work, and nothing you did was judged. Go on from where you stopped, and answer in the form that was asked.";

const LADDER_END = {
  work: "analysis at the end of the ladder",
  purpose: "analyze",
  policy: POLICY_OF_SHORT_LADDER,
  start: (app: TestApplication): Promise<unknown> => {
    const refusals = ["src/a.ts:1 is wrong", "src/b.ts:2 is wrong"];
    app.world.onGates = () => {
      const detail = refusals.shift();
      return detail === undefined ? { kind: "passed" } : { kind: "failed", gate: "tests", detail };
    };
    app.world.onAnalyze = () => ({ answer: "go_on", why: "Each round was refused on another line." });
    return plan(app, stream, oneStep);
  },
} as const;

const SESSIONS = [
  { ...PLANNING, report: "ReportPlan", answered: "StreamPlanned" },
  { ...DIAGNOSIS, report: "ReportDiagnosis", answered: "StepDiagnosed" },
  { ...REPLANNING, report: "ReportPlan", answered: "StreamReplanned" },
  { ...ANALYSIS, report: "ReportAnalysis", answered: "AnalystSaidGoOn" },
  { ...LADDER_END, report: "ReportAnalysis", answered: "AnalystSaidGoOnAtLadderEnd" },
  { ...REVIEW, report: "ReportReview", answered: "ReviewPassed" },
] as const;
type Session = (typeof SESSIONS)[number];

const askedFor = (app: TestApplication, { purpose }: Session) =>
  requestsFor(app.world).filter((request) => request.purpose === purpose);

const eventsWithNoSessionNamed = async (app: TestApplication) =>
  (await historyOf(app, stream)).map(({ body }) =>
    "session" in body ? { ...body, session: "of any run" } : body,
  );

function recordThatPlaceWasGiven(
  app: TestApplication,
  { report }: Session,
  { run }: RunRequest,
  left: { readonly session?: typeof CUT_SHORT },
): Promise<void> {
  return app.store.transaction(async (tx) => {
    const cut = (await tx.pendingEffects()).find(({ id }) => id === run.id);
    if (cut === undefined || !("ask" in cut.effect)) throw new Error("No effect asked for the session.");
    const outcome = { kind: "failed", why: "The run was stopped." } as const;
    const lastWord = { ask: cut.effect.ask, outcome, usage: { ...NO_USAGE, turns: 3 }, ...left };
    await handleCommand(app, tx, fromOwner("give-place"), stream, { type: "GivePlace" });
    await handleCommand(app, tx, fromOwner("last-word"), stream, { type: report, ...lastWord });
    await tx.completeEffect(cut.id);
  });
}

async function cutFirstSession(
  session: Session,
  left: { readonly session?: typeof CUT_SHORT },
  onceGoneOn: () => Promise<void> = async () => {},
): Promise<TestApplication> {
  const whole = testApplication({ policy: session.policy });
  const { world } = whole;
  const start = async (request: RunRequest) => {
    const report = await world.start(request);
    if (request.purpose !== session.purpose || request.workspace.stream !== stream) return report;
    if (askedFor(whole, session).length === 1) await recordThatPlaceWasGiven(whole, session, request, left);
    else await onceGoneOn();
    return report;
  };
  const { resume, listLostStarts, findKeptSession } = world;
  const app = { ...whole, runtime: { start, resume, listLostStarts, findKeptSession } };
  await session.start(app);
  return app;
}

describe.each(SESSIONS)("a session of the $work that was cut short to make room", (session) => {
  it("is named in the next request, which tells it to go on and tells a new one everything", async () => {
    const app = await cutFirstSession(session, { session: CUT_SHORT });
    await runUntilIdle(app);
    const [first, second, ...others] = askedFor(app, session);
    expect(others).toEqual([]);
    expect(second?.access).toBe("read");
    expect(second?.run).not.toEqual(first?.run);
    expect(second).toStrictEqual({
      ...first,
      run: second?.run,
      brief: { opening: first?.brief.opening, followUp: TOLD_TO_GO_ON },
      session: CUT_SHORT,
    });
  });

  it("is asked for as at first when it left no session to go on in", async () => {
    const app = await cutFirstSession(session, {});
    await runUntilIdle(app);
    const [first, second, ...others] = askedFor(app, session);
    expect(others).toEqual([]);
    expect(second).toStrictEqual({ ...first, run: second?.run });
    expect(Object.keys(second ?? {})).not.toContain("session");
    expect(Object.keys(second?.brief ?? {})).toEqual(["opening"]);
  });

  it("has the answer that it gives after going on read as any other", async () => {
    const app = await cutFirstSession(session, { session: CUT_SHORT });
    await runUntilIdle(app);
    const uncut = testApplication({ policy: session.policy });
    await session.start(uncut);
    await runUntilIdle(uncut);

    const events = await eventsWithNoSessionNamed(app);
    const afterGoingOn = events.slice(events.findIndex(({ type }) => type === "PlaceTakenAgain") + 1);
    expect(afterGoingOn[0]?.type).toBe(session.answered);
    expect(afterGoingOn).toEqual((await eventsWithNoSessionNamed(uncut)).slice(-afterGoingOn.length));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is not asked for again when the process died after it went on and answered", async () => {
    let die = () => {};
    const died = new Promise<void>((resolve) => {
      die = resolve;
    });
    const dying = await cutFirstSession(session, { session: CUT_SHORT }, () => {
      die();
      return new Promise<never>(() => {});
    });
    await Promise.race([runUntilIdle(dying), died]);
    expect((await statusOf(dying, stream)).status).not.toBe("merged");

    const { store, world, policy } = dying;
    const survivor = testApplication({ store, world, policy, ids: sequentialIds("second") });
    await runUntilIdle(survivor);
    expect(askedFor(survivor, session)).toHaveLength(2);
    expect((await statusOf(survivor, stream)).status).toBe("merged");
  });
});

describe("a review that goes on in the session that was cut short", () => {
  it("has its workspace cleared once more after it answered", async () => {
    const review = { ...REVIEW, report: "ReportReview", answered: "ReviewPassed" } as const;
    const app = await cutFirstSession(review, { session: CUT_SHORT });
    let openedBefore = 0;
    app.world.onReview = () => {
      openedBefore = app.world.opened.length;
      return { verdict: "approve", findings: [] };
    };
    await runUntilIdle(app);
    expect(askedFor(app, review)).toHaveLength(2);
    expect(app.world.opened.slice(openedBefore)).toEqual(["prepare stream-1"]);
  });
});
