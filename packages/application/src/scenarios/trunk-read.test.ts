import {
  EffectIdSchema,
  type GateOutcome,
  InstantSchema,
  MAX_GATE_NAME_CHARS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_SUMMARY_CHARS,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { summaryOf } from "../reports/summary.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_REMOTE_PASS, CALLS_OF_A_STEP } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";
import { checksWithTrunkAnswers, type TrunkAnswer } from "../testing/trunk-answers.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const checked = ProjectConfigSchema.parse({ ...TEST_PROJECT, remote, checks: { repository: "acme/shop" } });

const REFUSED: GateOutcome = { kind: "failed", gate: "verify", detail: "2 tests failed on main" };
const BEGINNING = InstantSchema.parse(0);
const FAR_AWAY = InstantSchema.parse(1_000_000_000_000);
const NOT_JUDGED = "The checks at the remote did not judge the commit: no check was started for it.";

const EARLIER_RUN = { address: "https://github.com/acme/shop/actions/runs/41", number: 41 };
const STOOD = { kind: "passed", standsOn: EARLIER_RUN } as const;

async function workUntilTrunkIsRead(trunk: readonly TrunkAnswer[], project = checked) {
  const world = new FakeWorld();
  const checks = checksWithTrunkAnswers(world, trunk);
  const troubles = new RecordedTroubles();
  const app = testApplication({ world, checks, project, troubles });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const history = await historyOf(app, stream);
  const read = history.map((event) => event.body).filter((body) => body.type.startsWith("Trunk"));
  return { app, world, checks, troubles, history, read };
}

describe("the trunk after a change entered it", () => {
  it("is red when its checks refused it twice, at the commit that took the change", async () => {
    const { app, world, checks, read } = await workUntilTrunkIsRead([REFUSED]);

    expect(read).toEqual([
      { type: "TrunkAskedAgain", gate: "verify", detail: "2 tests failed on main" },
      { type: "TrunkFailed", gate: "verify", detail: "2 tests failed on main" },
    ]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "red" } });
    expect(checks.judged.slice(1)).toEqual([world.trunk, world.trunk]);
  });

  it("is green when its checks passed it after they refused it once", async () => {
    const { app, read } = await workUntilTrunkIsRead([REFUSED, { kind: "passed" }]);

    expect(read).toEqual([
      { type: "TrunkAskedAgain", gate: "verify", detail: "2 tests failed on main" },
      { type: "TrunkPassed" },
    ]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "green" } });
  });

  it("is green when its checks passed it at once, and asked no more", async () => {
    const { app, world, checks, read } = await workUntilTrunkIsRead([{ kind: "passed" }]);

    expect(read).toStrictEqual([{ type: "TrunkPassed" }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "green" } });
    expect(checks.judged.slice(1)).toEqual([world.trunk]);
  });

  it("is green when its run stood on an earlier one, and the log says where that one is seen", async () => {
    const { app, read } = await workUntilTrunkIsRead([STOOD]);

    expect(read).toStrictEqual([{ type: "TrunkPassed", standsOn: EARLIER_RUN }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "green" } });
  });

  it("is unread when nothing judged it, which fails nothing and says why", async () => {
    const { app, troubles, history, read } = await workUntilTrunkIsRead([new Error(NOT_JUDGED)]);

    expect(read).toEqual([{ type: "TrunkUnread", why: NOT_JUDGED }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "unread" } });
    expect(history.map((event) => event.body.type)).not.toContain("StreamParked");
    expect(troubles.told).toEqual([]);
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("is red when a check printed more than the log holds, with its first line and the end of what it printed", async () => {
    const heading = "The check verify at the remote ended as failure. https://forge.test/runs/7\n";
    const detail = `${heading}${"x".repeat(6_000)}\nexpected 2, got 3`;
    const { app, troubles, history, read } = await workUntilTrunkIsRead([
      { kind: "failed", gate: "verify", detail },
    ]);

    expect(read.map((body) => body.type)).toEqual(["TrunkAskedAgain", "TrunkFailed"]);
    const [entry] = summaryOf([history], BEGINNING, FAR_AWAY).merged;
    if (entry?.trunk.kind !== "red") throw new Error("The trunk is not red.");
    expect(entry.trunk.detail).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(entry.trunk.detail.startsWith(`${heading}[what came between is not shown]\nx`)).toBe(true);
    expect(entry.trunk.detail.endsWith("x\nexpected 2, got 3")).toBe(true);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "red" } });
    expect(troubles.told).toEqual([]);
  });

  it("is unread with the start of why, when why is longer than the log holds", async () => {
    const long = `${NOT_JUDGED}${"x".repeat(5_000)}`;
    const { read } = await workUntilTrunkIsRead([new Error(long)]);

    expect(read).toEqual([{ type: "TrunkUnread", why: long.slice(0, MAX_SUMMARY_CHARS) }]);
  });

  it("is given up as a trouble that names it, when what was read could never be recorded", async () => {
    const clock = handClock();
    const world = new FakeWorld();
    const troubles = new RecordedTroubles();
    const unrecordable = {
      kind: "failed",
      gate: "v".repeat(MAX_GATE_NAME_CHARS + 1),
      detail: "red",
    } as const;
    const app = testApplication({
      world,
      checks: checksWithTrunkAnswers(world, [unrecordable]),
      project: checked,
      clock,
      troubles,
    });
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(troubles.told).toHaveLength(1);
    expect(troubles.told[0]?.wrong[0]).toMatch(
      /^The reading of the trunk after the stream stream-1 entered it was given up after 3 tries/,
    );
    expect(world.notices).toHaveLength(1);
  });

  it("is not read in a project without checks at its remote: nothing is recorded of it", async () => {
    const { app, world, checks, read } = await workUntilTrunkIsRead([REFUSED], TEST_PROJECT);

    expect(read).toEqual([]);
    expect(checks.judged).toEqual([]);
    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("is read after the notice that the stream is in the trunk, which is still sent", async () => {
    const { world, read } = await workUntilTrunkIsRead([REFUSED]);

    expect(read).toHaveLength(2);
    expect(world.notices).toMatchObject([{ ending: "merged", commit: world.trunk, stream }]);
  });

  it("waits behind the notice that the stream is in the trunk, when that notice waits for its next try", async () => {
    const clock = handClock();
    const world = new FakeWorld();
    const checks = checksWithTrunkAnswers(world, [{ kind: "passed" }]);
    const app = testApplication({ world, checks, project: checked, clock });
    let refusals = 1;
    world.onNotice = () => {
      if (refusals-- > 0) throw new Error("The address of the notices is away.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(checks.judged).toHaveLength(1);

    await runPastPauses(app, clock);
    expect(world.notices).toHaveLength(1);
    expect(checks.judged).toHaveLength(2);
    expect(checks.judged.at(-1)).toBe(world.trunk);
  });

  it("keeps the notice that the stream is in the trunk when what was read of the trunk is told first", async () => {
    const clock = handClock();
    const world = new FakeWorld();
    const app = testApplication({
      world,
      checks: checksWithTrunkAnswers(world, []),
      project: checked,
      clock,
    });
    let refusals = 1;
    world.onNotice = () => {
      if (refusals-- > 0) throw new Error("The address of the notices is away.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const [first] = await historyOf(app, stream);
    if (!first) throw new Error("The stream has no event.");
    const meta = systemCommandMeta(app, {
      organization: first.meta.organization,
      project: first.meta.project,
    });
    const report = {
      type: "ReportTrunk",
      commit: world.trunk,
      reading: 1,
      outcome: { kind: "passed" },
    } as const;
    await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, report));

    expect(
      (await app.store.transaction((tx) => tx.pendingEffects())).map((each) => each.effect.kind),
    ).toEqual(["Announce", "ReadTrunk"]);
    await runPastPauses(app, clock);
    expect(world.notices).toMatchObject([{ ending: "merged", commit: world.trunk }]);
  });

  it("gives the same log when a reading is carried out again, the first or the second", async () => {
    const { app, world, history } = await workUntilTrunkIsRead([REFUSED]);
    const [first] = history;
    if (!first) throw new Error("The stream has no event.");
    const origin = { organization: first.meta.organization, project: first.meta.project };
    const again = [1, 2].map((reading) => ({
      id: EffectIdSchema.parse(`read-again-${reading}`),
      stream,
      origin,
      effect: { kind: "ReadTrunk", commit: world.trunk, reading } as const,
    }));
    await app.store.transaction((tx) => tx.enqueue(again));
    await runUntilIdle(app);

    expect(await historyOf(app, stream)).toEqual(history);
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });
});

const refusal = { gate: "verify", detail: "2 tests failed on main" };
const verdicts = [
  { how: "green", verdict: "green", trunk: [{ kind: "passed" }], read: [{ type: "TrunkPassed" }] },
  {
    how: "green on an earlier run",
    verdict: "green",
    trunk: [STOOD],
    read: [{ type: "TrunkPassed", standsOn: EARLIER_RUN }],
  },
  {
    how: "red",
    verdict: "red",
    trunk: [REFUSED],
    read: ["TrunkAskedAgain", "TrunkFailed"].map((type) => ({ type, ...refusal })),
  },
  {
    how: "unread",
    verdict: "unread",
    trunk: [new Error(NOT_JUDGED)],
    read: [{ type: "TrunkUnread", why: NOT_JUDGED }],
  },
] as const;

const CALLS_BEFORE_TRUNK_IS_READ = CALLS_OF_A_STEP + CALLS_OF_A_REMOTE_PASS + CALLS_FROM_THE_TRUNK_ON;

describe.each(verdicts)("the process dying while the trunk is read $how", ({ verdict, trunk, read }) => {
  const calls = CALLS_BEFORE_TRUNK_IS_READ + read.length;

  it("dies at every call that the work makes: none is left out", async () => {
    const world = new FakeWorld();
    const app = testApplication({ world, checks: checksWithTrunkAnswers(world, trunk), project: checked });
    const made = await callsIn(app, async (living) => {
      await plan(living, stream, oneStep);
      await runUntilIdle(living);
    });
    expect(made).toBe(calls);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: a new process reads the trunk as one that lived through it",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const checks = checksWithTrunkAnswers(world, trunk);
      const parts = { store, world, checks, project: checked };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const bodies = (await historyOf(survivor, stream)).map((event) => event.body);
      expect(bodies.filter((body) => body.type.startsWith("Trunk"))).toStrictEqual(read);
      expect(await statusOf(survivor, stream)).toMatchObject({ status: "merged", trunk: { verdict } });
      expect(await survivor.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
    },
  );
});
