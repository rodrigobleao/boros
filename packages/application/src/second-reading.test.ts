import {
  InstantSchema,
  MAX_ASSUMPTIONS,
  MAX_STEPS,
  MAX_SUMMARY_CHARS,
  MS_PER_MINUTE,
  PolicySchema,
  StreamIdSchema,
} from "@boros/kernel";
import { filled, fullPlanOf } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { carryOutSecondReading } from "./carry-out-second-reading.ts";
import { dispatch } from "./dispatch.ts";
import { nextWake, releaseStranded, runUntilIdle } from "./run.ts";
import { REVIEW_VERDICT_JSON_SCHEMA, RunRequestSchema } from "./run-contract.ts";
import { MAX_SHOWN_PATCH_CHARS } from "./second-reading-brief.ts";
import { handClock } from "./testing/clocks.ts";
import { DONE } from "./testing/endings.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, open, plan, statusOf, stream, until } from "./testing/requests.ts";
import {
  changeOfNamedTier,
  FIRST_REVIEWER,
  READ_AGAIN_POLICY,
  SECOND_READER,
  secondReadingsAskedOf,
  secondVerdictsIn,
  workUntilReadingIsAsked,
} from "./testing/second-readings.ts";
import { stopStrays } from "./work.ts";

const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

function readAgainApplication(parts: Parameters<typeof testApplication>[0] = {}) {
  const app = testApplication({ policy: READ_AGAIN_POLICY, ...parts });
  app.world.onChange = changeOfNamedTier;
  return app;
}

const inTrunk = (app: ReturnType<typeof readAgainApplication>) => ({
  status: "merged",
  commit: app.world.trunk,
});

describe("a change of a named tier that entered the trunk by itself", () => {
  it("is read again by another route, in the repository of the project, which it may not write", async () => {
    const app = readAgainApplication();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [reading, ...others] = secondReadingsAskedOf(app);
    expect(others).toEqual([]);
    expect(reading).toMatchObject({
      purpose: "review",
      workspace: { stream, path: TEST_PROJECT.repository },
      step: 0,
      attempt: 1,
      route: SECOND_READER,
      access: "read",
      answer: REVIEW_VERDICT_JSON_SCHEMA,
    });
    expect(reading?.isolation.protectedPaths).toContain(TEST_PROJECT.repository);
    const opening = reading?.brief.opening ?? "";
    expect(opening).toMatch(/An earlier review passed it.*\n\nWhat the change is for:\nSell books\n/);
    expect(opening).toContain(`Its risk tier is T2, and it entered the trunk as ${app.world.trunk}.`);
    expect(opening).toContain(`name the stream ${stream}, are this change.`);
    expect(opening).toContain(app.skills.review.trim());
    expect(opening).toContain(
      await app.workspaces.patchBroughtIntoTrunk(TEST_PROJECT, stream, app.world.trunk),
    );
    expect(app.world.requests.filter(({ route }) => route.runtime === FIRST_REVIEWER.runtime)).toHaveLength(
      1,
    );
    expect(secondVerdictsIn(await historyOf(app, stream))).toEqual([{ kind: "no_defect_found" }]);
    expect(await statusOf(app, stream)).toEqual(inTrunk(app));
  });

  it("is told to a reader as one that nobody read before, when its tier asked for no review", async () => {
    const unreviewed = PolicySchema.parse({ ...READ_AGAIN_POLICY, review: { fromTier: "T3" } });
    const app = readAgainApplication({ policy: unreviewed });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(secondReadingsAskedOf(app)[0]?.brief.opening).toContain("nobody read it before it entered");
  });

  it.each([
    [
      "defects, with their findings",
      { verdict: "reject", findings: [finding] },
      { kind: "defects_found", findings: [finding] },
    ],
    [
      "no verdict, when it rejects and names no problem",
      { verdict: "reject", findings: [] },
      { kind: "no_verdict", why: "The reviewer rejected the change and named no problem." },
    ],
    [
      "no verdict, when its run failed",
      { kind: "failed", why: "It crashed." },
      { kind: "no_verdict", why: "It crashed." },
    ],
  ] as const)("records %s, once, and is not read a third time", async (_what, answer, verdict) => {
    const app = readAgainApplication();
    app.world.onReview = ({ route }) =>
      route.runtime !== SECOND_READER.runtime
        ? { verdict: "approve", findings: [] }
        : "verdict" in answer
          ? { ...answer, findings: [...answer.findings] }
          : answer;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await runUntilIdle(app);

    expect(secondReadingsAskedOf(app)).toHaveLength(1);
    expect(secondVerdictsIn(await historyOf(app, stream))).toEqual([verdict]);
    expect(await statusOf(app, stream)).toEqual(inTrunk(app));
  });

  it("waits for a reader that is out of quota, and is read by the same one at the instant it gave", async () => {
    const clock = handClock();
    const app = readAgainApplication({ clock });
    app.world.remembers = false;
    const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    app.world.onReview = () =>
      secondReadingsAskedOf(app).length === 1
        ? { kind: "postponed", why: "out of quota", until: resetsAt }
        : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject(inTrunk(app));
    expect(secondVerdictsIn(await historyOf(app, stream))).toEqual([]);
    expect(await nextWake(app)).toBe(resetsAt);

    clock.advance(30 * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect(secondReadingsAskedOf(app).map(({ route }) => route)).toEqual([SECOND_READER, SECOND_READER]);
    expect(secondVerdictsIn(await historyOf(app, stream))).toEqual([{ kind: "no_defect_found" }]);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("gets no verdict, and stays in the trunk, when its reading cannot be carried out", async () => {
    const clock = handClock();
    const app = readAgainApplication({ clock });
    app.world.patchBroughtIntoTrunk = async () => {
      throw new Error("the repository is gone");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    const verdicts = secondVerdictsIn(await historyOf(app, stream));
    expect(verdicts).toEqual([
      { kind: "no_verdict", why: expect.stringContaining("the repository is gone") },
    ]);
    expect(await statusOf(app, stream)).toEqual(inTrunk(app));
  });

  it("gets no verdict when nothing was going to answer for its reading", async () => {
    const app = readAgainApplication();
    await plan(app, stream, oneStep);
    const reading = await workUntilReadingIsAsked(app, stream);
    await app.store.transaction((tx) => tx.completeEffect(reading.id));

    expect(await releaseStranded(app)).toBe(0);
    await runUntilIdle(app);
    expect(await releaseStranded(app)).toBe(1);
    expect(secondVerdictsIn(await historyOf(app, stream))).toEqual([
      { kind: "no_verdict", why: "The stream waited for an answer that nothing was going to give." },
    ]);
  });
});

describe("a second reading that is asked for twice", () => {
  it("is carried out once and gives the same report, and counts once", async () => {
    const app = readAgainApplication();
    await plan(app, stream, oneStep);
    const reading = await workUntilReadingIsAsked(app, stream);
    if (reading.effect.kind !== "ReadMergedChange") throw new Error("No reading was asked.");

    const report = await carryOutSecondReading(app, TEST_PROJECT, reading, reading.effect);
    expect(await carryOutSecondReading(app, TEST_PROJECT, reading, reading.effect)).toEqual(report);
    await dispatch(app, reading);
    await dispatch(app, reading);

    expect(secondReadingsAskedOf(app)).toHaveLength(1);
    expect(secondVerdictsIn(await historyOf(app, stream))).toHaveLength(1);
  });

  it("is work of a pending effect, which a boros that starts leaves alone", async () => {
    const app = readAgainApplication();
    await plan(app, stream, oneStep);
    const { id } = await workUntilReadingIsAsked(app, stream);
    app.world.left = [{ kind: "run", ref: { stream, id } }];

    expect(await stopStrays(app)).toBe(0);
    expect(app.world.stopped).toEqual([]);
  });
});

describe("the notice that a stream merged, while its second reading is asked", () => {
  it("is told before the reading starts, one after the other", async () => {
    const app = readAgainApplication();
    let isTelling = false;
    const announce = app.world.announce.bind(app.world);
    app.world.announce = async (project, notice) => {
      isTelling = true;
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
      await announce(project, notice);
      isTelling = false;
    };
    const tellingAtReading: boolean[] = [];
    app.world.onReview = () => {
      tellingAtReading.push(isTelling);
      return { verdict: "approve", findings: [] };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(tellingAtReading).toEqual([false, false]);
    expect(app.world.notices).toHaveLength(1);
  });

  it("is still told when it had to wait for its next try and the reading ended first, as it was at the merge", async () => {
    const clock = handClock();
    const app = readAgainApplication({ clock });
    let tries = 0;
    app.world.onNotice = () => {
      tries += 1;
      if (tries === 1) throw new Error("nobody answers");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(secondVerdictsIn(await historyOf(app, stream))).toHaveLength(1);
    expect(app.world.notices).toEqual([]);

    const mergedAt = (await historyOf(app, stream)).find(({ body }) => body.type === "StreamMerged");
    await runPastPauses(app, clock);
    expect(app.world.notices).toEqual([
      expect.objectContaining({
        ending: "merged",
        commit: app.world.trunk,
        sessions: 2,
        at: mergedAt?.meta.occurredAt,
      }),
    ]);
  });

  it("waits for no place, while the reading waits for the one that an older stream holds", async () => {
    const [older, younger] = [StreamIdSchema.parse("older"), StreamIdSchema.parse("younger")];
    const [store, world] = [new MemoryStore(), new FakeWorld()];
    const two = testApplication({ store, world, policy: READ_AGAIN_POLICY });
    world.onChange = changeOfNamedTier;
    await plan(two, older, oneStep);
    await plan(two, younger, oneStep);
    await workUntilReadingIsAsked(two, younger);

    const onePlace = PolicySchema.parse({ ...READ_AGAIN_POLICY, maxConcurrentStreams: 1 });
    const one = testApplication({ store, world, policy: onePlace });
    let readingsWhileOlderRan = 0;
    world.onRun = async () => {
      await until(() => world.notices.some((notice) => notice.stream === younger));
      readingsWhileOlderRan = secondReadingsAskedOf(one).length;
      return DONE;
    };
    await runUntilIdle(one);

    expect(readingsWhileOlderRan).toBe(0);
    expect(secondVerdictsIn(await historyOf(one, younger))).toHaveLength(1);
    expect(secondVerdictsIn(await historyOf(one, older))).toHaveLength(1);
  });
});

describe("the largest brief of a second reading", () => {
  it("parses as a run request with every part of it as long as it may be, and a patch longer than is shown", async () => {
    const tested = readAgainApplication();
    const guidance = filled("Leave style to the linter.", 5_000);
    const app = { ...tested, skills: { ...tested.skills, review: guidance } };
    const assumptions = Array.from({ length: MAX_ASSUMPTIONS }, (_, index) =>
      filled(`Assumption ${index}.`, MAX_SUMMARY_CHARS),
    );
    app.world.onPlan = () => ({ steps: fullPlanOf(MAX_STEPS), assumptions });
    app.world.patchBroughtIntoTrunk = async () => "x".repeat(MAX_SHOWN_PATCH_CHARS * 2);
    await open(app, stream, filled("Sell books.", 2_000));
    await runUntilIdle(app);

    const [reading] = secondReadingsAskedOf(app);
    expect(RunRequestSchema.safeParse(reading).data).toEqual(reading);
    for (const part of [...assumptions, guidance, "x".repeat(MAX_SHOWN_PATCH_CHARS)]) {
      expect(reading?.brief.opening).toContain(part);
    }
  });
});
