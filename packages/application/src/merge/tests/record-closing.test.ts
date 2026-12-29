import { type ParkReason, ParkReasonSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { CALLS_OF_A_STEP } from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { FakeRecords } from "../../testing/records.ts";
import { oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { closingOf } from "../change-record.ts";

const recorded = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  pullRequests: { repository: "acme/shop" },
});

/** One try for each step: a stream that the trunk refuses once is parked there. */
const ONE_TRY = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

const ABOUT = "the record of the stream stream-1 at the forge";
const BRANCH = "boros/checks/stream-1";
const CLASHED =
  "boros will not take this change into the trunk: the trunk refused the change because other work changed the same lines first.";
const CANCELLED =
  "boros will not take this change into the trunk: whoever answers for the work told the stream to stop.";
const REFUSED = "GitHub answered 403 to PATCH /repos/acme/shop/pulls/1";

/** Works on one request of a project whose trunk refuses it for a clash, until it is parked. */
async function parkedByClash(project = recorded, records = new FakeRecords()) {
  const troubles = new RecordedTroubles();
  const app = testApplication({ project, policy: ONE_TRY, records, troubles });
  app.world.onIntegrate = () => ({ kind: "conflict" });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return { app, records, troubles };
}

describe("the record of a stream that is over without being in the trunk", () => {
  it("is closed when the trunk refused the stream for a clash until it was parked, saying so", async () => {
    const { app, records, troubles } = await parkedByClash();

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      at: { status: "integrating" },
    });
    expect(records.asked).toHaveLength(1);
    expect(records.closings).toEqual([{ head: BRANCH, reason: CLASHED }]);
    expect(records.closed.get(stream)).toBe(CLASHED);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "attempts_exhausted" }]);
    // The opening and the closing each said that nothing is wrong with the record.
    expect(troubles.told).toEqual([
      { about: ABOUT, wrong: [] },
      { about: ABOUT, wrong: [] },
    ]);
  });

  it("is closed when the stream is cancelled after the record was opened, saying so", async () => {
    const records = new FakeRecords();
    const app = testApplication({ project: recorded, records });
    let refused = 0;
    app.world.onIntegrate = () => (refused++ === 0 ? { kind: "conflict" } : undefined);
    // The run that would settle the clash waits for its runtime, and the owner cancels meanwhile.
    app.world.onRun = (request) =>
      request.attempt === 1 ? { kind: "succeeded", summary: "done" } : { kind: "postponed", why: "busy" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(records.asked).toHaveLength(1);
    expect(records.closings).toEqual([]);

    await tell(app, stream, { type: "CancelStream", why: "Not now." });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(records.closings).toEqual([{ head: BRANCH, reason: CANCELLED }]);
    expect(records.closed.get(stream)).toBe(CANCELLED);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "cancelled" }]);
  });

  it("is closed once for a stream that was parked and then cancelled: its end was told already", async () => {
    const { app, records } = await parkedByClash();
    expect(records.closings).toHaveLength(1);
    await tell(app, stream, { type: "CancelStream", why: "Not now." });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(records.closings).toHaveLength(1);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "attempts_exhausted" }]);
  });

  it("is never asked to close for a stream parked before the trunk was asked to take it", async () => {
    const records = new FakeRecords();
    const app = testApplication({ project: recorded, records });
    await plan(app, stream, oneStep);
    await tell(app, stream, { type: "CancelStream", why: "Not now." });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(records.asked).toEqual([]);
    expect(records.closings).toEqual([]);
    expect(app.world.notices).toMatchObject([{ ending: "parked" }]);
  });

  it("is never asked to close by a project that asks for no records", async () => {
    const { app, records, troubles } = await parkedByClash(TEST_PROJECT);

    expect((await statusOf(app, stream)).status).toBe("parked");
    expect(records.closings).toEqual([]);
    expect(troubles.told).toEqual([]);
    expect(app.world.notices).toMatchObject([{ ending: "parked" }]);
  });

  it("stops nothing when the forge refuses to close it: the stream stays parked, the notice goes, and the trouble is told", async () => {
    const records = new FakeRecords();
    records.onClose = () => {
      throw new Error(REFUSED);
    };
    const { app, troubles } = await parkedByClash(recorded, records);

    expect((await statusOf(app, stream)).status).toBe("parked");
    expect(records.closings).toEqual([{ head: BRANCH, reason: CLASHED }]);
    expect(records.closed.has(stream)).toBe(false);
    expect(app.world.notices).toMatchObject([{ ending: "parked" }]);
    expect(troubles.told.at(-1)).toEqual({
      about: ABOUT,
      wrong: [`The stream stream-1 is parked, and its record at the forge could not be closed. ${REFUSED}`],
    });
  });

  it("is closed when the notice is tried again after the forge refused once, and the trouble is over", async () => {
    const records = new FakeRecords();
    let closings = 0;
    records.onClose = () => {
      if (closings++ === 0) throw new Error(REFUSED);
    };
    const troubles = new RecordedTroubles();
    const clock = handClock();
    const app = testApplication({ clock, project: recorded, policy: ONE_TRY, records, troubles });
    app.world.onIntegrate = () => ({ kind: "conflict" });
    let notices = 0;
    app.world.onNotice = () => {
      if (notices++ === 0) throw new Error("The hook is away.");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(records.closings).toEqual([
      { head: BRANCH, reason: CLASHED },
      { head: BRANCH, reason: CLASHED },
    ]);
    expect(records.closed.get(stream)).toBe(CLASHED);
    expect(app.world.notices).toMatchObject([{ ending: "parked" }]);
    expect(troubles.told.filter((told) => told.about === ABOUT).slice(-2)).toEqual([
      { about: ABOUT, wrong: [expect.stringContaining("could not be closed")] },
      { about: ABOUT, wrong: [] },
    ]);
  });

  it("is opened again when the parked stream is taken up again and reaches the trunk", async () => {
    const { app, records } = await parkedByClash();
    app.world.onIntegrate = () => undefined;

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
      record: FakeRecords.placeOf(stream),
    });
    expect(records.asked).toHaveLength(2);
    expect(records.held.get(stream)?.commit).toBe(app.world.trunk);
    expect(records.closed.has(stream)).toBe(false);
    expect(records.closings).toHaveLength(1);
    expect(app.world.notices).toMatchObject([{ ending: "parked" }, { ending: "merged" }]);
  });
});

describe("the sentence that closes the record of a parked stream", () => {
  const said: Record<ParkReason, string> = {
    attempts_exhausted: "the work on one of its steps failed as many times as it may.",
    runs_without_turn: "the runs of its agent kept ending before the agent had a turn.",
    vendor_refused_request:
      "the vendor of its agent refused the request of boros as invalid, twice at one step, which says nothing of the work.",
    out_of_reach: "the only work left in one of its steps is outside what a run may change.",
    could_not_run: "one of its gates, or a command of its setup, could not run, so its work was not judged.",
    blocked_outside:
      "a run of one of its steps said that what stops it is outside its folder: boros, the machine or the setup.",
    conflict: "the trunk refused the change because other work changed the same lines first.",
    broken_after_rebase: "put on top of the trunk as it is now, the change no longer passes its gates.",
    effect_failed: "a part of the work that boros carries out kept failing, so the stream stopped.",
    budget_exhausted:
      "an older boros stopped the stream at a limit on what one could spend, which boros no longer has.",
    ended_by_analyst: "the stream spent more than was forecast, and the analyst that read it said to end it.",
    planning_failed: "the work could not be planned.",
    review_not_converging: "its reviews kept finding problems, round after round.",
    review_failed: "its review could not be carried out.",
    needs_authorization: "the change is riskier than its request lets in, and nobody let it in.",
    cancelled: "whoever answers for the work told the stream to stop.",
    after_ended: "a stream that it was to come after will not enter the trunk.",
  };

  it.each(ParkReasonSchema.options)(
    "says in plain words why a stream parked for %s will not enter",
    (reason) => {
      expect(closingOf(reason)).toBe(`boros will not take this change into the trunk: ${said[reason]}`);
    },
  );

  it("says that the work kept failing, and no clash, when taking the stream into the trunk kept failing", async () => {
    const records = new FakeRecords();
    const clock = handClock();
    const app = testApplication({ clock, project: recorded, records });
    app.world.onIntegrate = () => {
      throw new Error("The trunk is away.");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      at: { status: "integrating" },
    });
    expect(records.closings).toEqual([{ head: BRANCH, reason: closingOf("effect_failed") }]);
  });
});

const OFFER = CALLS_OF_A_STEP + 1;
const OPEN = OFFER + 1;
const TRUNK = OPEN + 1;
const PATHS_OF_SEALED_STEP_ASKED = TRUNK + 1;
const ANALYST = PATHS_OF_SEALED_STEP_ASKED + 1;
const CLOSE = ANALYST + 1;
const NOTICE = CLOSE + 1;
const CALLS = NOTICE;

describe("the process dying at any call, on the way to a parked stream that has a record", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ project: recorded, policy: ONE_TRY });
    app.world.onIntegrate = () => ({ kind: "conflict" });
    const made = await callsIn(app, async (living) => {
      await plan(living, stream, oneStep);
      await runUntilIdle(living);
    });
    expect(made).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process parks the stream, closes its record once and sends the notice",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      world.onIntegrate = () => ({ kind: "conflict" });
      const records = new FakeRecords();
      const parts = { store, world, records, project: recorded, policy: ONE_TRY };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toMatchObject({
        status: "parked",
        reason: "attempts_exhausted",
      });
      expect(records.closed.get(stream)).toBe(CLASHED);
      // The notice is carried out again only by a process that finds it still pending, and then the
      // record is closed again, which finds it closed and changes nothing.
      const died = (call: number, moment: string) => death.atCall === call && death.moment === moment;
      const closedAgain = died(CLOSE, "after") || death.atCall === NOTICE;
      expect(records.closings).toEqual(
        Array.from({ length: closedAgain ? 2 : 1 }, () => ({ head: BRANCH, reason: CLASHED })),
      );
      expect(world.notices.map((notice) => notice.ending)).toEqual(
        died(NOTICE, "after") ? ["parked", "parked"] : ["parked"],
      );
    },
  );
});
