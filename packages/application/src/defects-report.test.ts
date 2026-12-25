import { type DefectsReport, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutDefectsReport } from "./carry-out-defects-report.ts";
import { dispatch } from "./dispatch.ts";
import { openingOf, ownOpening } from "./history.ts";
import { ProjectConfigSchema } from "./project.ts";
import { nextWake, releaseStranded, runUntilIdle } from "./run.ts";
import { type HandClock, handClock } from "./testing/clocks.ts";
import { FakeDefectIssues } from "./testing/defect-issues.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, open, plan, statusOf, stream } from "./testing/requests.ts";
import {
  changeOfNamedTier,
  DEFECT,
  findDefectsIn,
  PROJECT_WITH_ISSUES,
  READ_AGAIN_POLICY,
  reportsOfDefectsIn,
  SECOND_READER,
  workUntilAsked,
} from "./testing/second-readings.ts";

const PROJECT_WITH_BOTH = ProjectConfigSchema.parse({ ...PROJECT_WITH_ISSUES, improve: {} });

function applicationWhoseReadingFindsDefects(
  parts: Parameters<typeof testApplication>[0],
): TestApplication & { readonly defectIssues: FakeDefectIssues } {
  const defectIssues = new FakeDefectIssues();
  const app = testApplication({ policy: READ_AGAIN_POLICY, ...parts, defectIssues });
  app.world.onChange = changeOfNamedTier;
  findDefectsIn(app.world, stream);
  return { ...app, defectIssues };
}

async function reportsOf(app: TestApplication): Promise<DefectsReport[]> {
  return reportsOfDefectsIn(await historyOf(app, stream));
}

async function mendingStreamsOf(app: TestApplication) {
  const streams = await app.store.transaction((tx) => tx.streams());
  return streams.filter((each) => each !== stream);
}

async function expectStillInTrunk(app: TestApplication): Promise<void> {
  const history = await historyOf(app, stream);
  const merged = history.find(({ body }) => body.type === "StreamMerged")?.body;
  expect(await statusOf(app, stream)).toEqual({
    status: "merged",
    commit: merged?.type === "StreamMerged" ? merged.commit : undefined,
  });
}

describe("the defects of a second reading, in a project that lets boros ask work of it", () => {
  it("become a request that boros makes for itself, and no issue, though the project has issues too", async () => {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_BOTH });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [mending, ...others] = await mendingStreamsOf(app);
    if (mending === undefined) throw new Error("No stream was opened to mend the defects.");
    expect(others).toEqual([]);
    expect(mending).toMatch(/^improve-mend-stream-1-/);
    expect(await reportsOf(app)).toEqual([{ kind: "request", stream: mending }]);
    expect(app.defectIssues.held.size).toBe(0);
    await expectStillInTrunk(app);

    const history = await historyOf(app, stream);
    const merged = history.find(({ body }) => body.type === "StreamMerged")?.body;
    if (merged?.type !== "StreamMerged") throw new Error("The stream did not merge.");
    const opening = ownOpening(await historyOf(app, mending));
    expect(opening?.meta).toMatchObject({ organization: "acme", project: "shop", actor: { kind: "system" } });
    expect(opening?.body).toStrictEqual({
      type: "StreamOpened",
      intent: expect.stringContaining(`1. ${DEFECT.path}:${DEFECT.line}: ${DEFECT.problem} What shows it:`),
      evidence: [`second reading: stream-1 » found 1 defect in the trunk at ${merged.commit}`],
    });
    expect(opening?.body).toMatchObject({ intent: expect.stringContaining(`the stream ${stream} left`) });
    expect(opening?.body).toMatchObject({ intent: expect.stringContaining(`the commit ${merged.commit}.`) });
  });

  it("are mended under the policy of what boros asks of itself: parked where the same change asked by the owner enters", async () => {
    const lenient = PolicySchema.parse({ ...READ_AGAIN_POLICY, risk: { autonomy: "T3" } });
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_BOTH, policy: lenient });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [mending = stream] = await mendingStreamsOf(app);
    await expectStillInTrunk(app);
    expect(await statusOf(app, mending)).toMatchObject({ status: "parked", reason: "needs_authorization" });
  });

  it("are asked to be mended also when the bounds of `improve` leave no room", async () => {
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, improve: { perDay: 1, open: 1 } });
    const app = applicationWhoseReadingFindsDefects({ project });
    const other = StreamIdSchema.parse("stream-2");
    findDefectsIn(app.world, stream, other);
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);

    const mending = (await mendingStreamsOf(app)).filter((each) => each !== other);
    expect(mending).toHaveLength(2);
    expect(reportsOfDefectsIn(await historyOf(app, other))).toHaveLength(1);
  });

  it("open one stream when their report is carried out twice, as after a crash", async () => {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_BOTH });
    await plan(app, stream, oneStep);
    const pending = await workUntilAsked(app, stream, "ReportDefects");
    if (pending.effect.kind !== "ReportDefects") throw new Error("No report was asked.");

    const first = await carryOutDefectsReport(app, PROJECT_WITH_BOTH, pending, pending.effect);
    const opened = await mendingStreamsOf(app);
    const again = { ...app, clock: handClock(9_000_000) };
    expect(await carryOutDefectsReport(again, PROJECT_WITH_BOTH, pending, pending.effect)).toEqual(first);
    await dispatch(app, pending);
    await dispatch(app, pending);

    expect(await mendingStreamsOf(app)).toEqual(opened);
    expect(opened).toHaveLength(1);
    expect(await historyOf(app, opened[0] ?? stream)).toHaveLength(1);
    expect(await reportsOf(app)).toEqual([{ kind: "request", stream: opened[0] }]);
  });

  it("are not taken for asked when another stream has the name, which stays as it was", async () => {
    const clock = handClock();
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_BOTH, clock });
    await plan(app, stream, oneStep);
    const pending = await workUntilAsked(app, stream, "ReportDefects");
    if (pending.effect.kind !== "ReportDefects") throw new Error("No report was asked.");
    const twin = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_BOTH });
    await carryOutDefectsReport(twin, PROJECT_WITH_BOTH, pending, pending.effect);
    const [name = stream] = await mendingStreamsOf(twin);
    await open(app, name, "Other work");
    await runPastPauses(app, clock);

    expect(await reportsOf(app)).toEqual([
      {
        kind: "failed",
        why: `The request to mend the defects was not opened: a stream is named ${name} already.`,
      },
    ]);
    expect(openingOf(await historyOf(app, name))).toBe(`open-${name}`);
    await expectStillInTrunk(app);
  });
});

describe("the defects of a second reading, in a project that boros may not ask work of", () => {
  it("are told in an issue when it has issues, with who read the change and what was found", async () => {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_ISSUES });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await reportsOf(app)).toEqual([{ kind: "issue", place: FakeDefectIssues.placeOf(stream) }]);
    expect([...app.defectIssues.held.values()]).toEqual([
      { stream, commit: app.world.trunk, tier: "T2", readBy: SECOND_READER, findings: [DEFECT] },
    ]);
    expect(await mendingStreamsOf(app)).toEqual([]);
    await expectStillInTrunk(app);
  });

  it("open one issue when their report is carried out twice, as after a crash", async () => {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_ISSUES });
    await plan(app, stream, oneStep);
    const pending = await workUntilAsked(app, stream, "ReportDefects");
    if (pending.effect.kind !== "ReportDefects") throw new Error("No report was asked.");

    const first = await carryOutDefectsReport(app, PROJECT_WITH_ISSUES, pending, pending.effect);
    expect(await carryOutDefectsReport(app, PROJECT_WITH_ISSUES, pending, pending.effect)).toEqual(first);
    await dispatch(app, pending);
    await dispatch(app, pending);

    expect(app.defectIssues.held.size).toBe(1);
    expect(await reportsOf(app)).toHaveLength(1);
  });

  it("stay in the log when it has no issues either, and that is recorded", async () => {
    const app = applicationWhoseReadingFindsDefects({});
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await reportsOf(app)).toEqual([{ kind: "nowhere" }]);
    expect(await mendingStreamsOf(app)).toEqual([]);
    await expectStillInTrunk(app);
  });
});

describe("a forge that fails while the defects are told", () => {
  async function toldWhileForgeFails(times: number, clock: HandClock) {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_ISSUES, clock });
    let tries = 0;
    app.defectIssues.onOpen = () => {
      tries += 1;
      if (tries <= times) throw new Error("the forge is away");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    return { app, triesSoFar: () => tries };
  }

  it("is asked again after the pause of the policy, and the stream stays merged meanwhile", async () => {
    const clock = handClock();
    const { app, triesSoFar } = await toldWhileForgeFails(1, clock);
    expect(triesSoFar()).toBe(1);
    expect(await reportsOf(app)).toEqual([]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await nextWake(app)).toBeGreaterThan(clock.now());

    await runPastPauses(app, clock);
    expect(triesSoFar()).toBe(2);
    expect(await reportsOf(app)).toEqual([{ kind: "issue", place: FakeDefectIssues.placeOf(stream) }]);
  });

  it("is given up after its tries, which is recorded with why, and neither parks nor reopens the stream", async () => {
    const clock = handClock();
    const { app, triesSoFar } = await toldWhileForgeFails(Number.POSITIVE_INFINITY, clock);
    await runPastPauses(app, clock);
    clock.advance(24 * 60 * MS_PER_MINUTE);
    await runUntilIdle(app);

    expect(triesSoFar()).toBe(3);
    expect(await reportsOf(app)).toEqual([{ kind: "failed", why: "the forge is away" }]);
    await expectStillInTrunk(app);
    expect(await app.store.transaction((tx) => tx.openStreams())).toEqual([]);
    expect(app.world.notices).toHaveLength(1);
  });

  it("is recorded as failed when nothing was going to answer for the report", async () => {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_ISSUES });
    await plan(app, stream, oneStep);
    const { id } = await workUntilAsked(app, stream, "ReportDefects");
    await app.store.transaction((tx) => tx.completeEffect(id));

    expect(await releaseStranded(app)).toBe(1);
    expect(await reportsOf(app)).toEqual([
      { kind: "failed", why: "The stream waited for an answer that nothing was going to give." },
    ]);
    await expectStillInTrunk(app);
  });
});
