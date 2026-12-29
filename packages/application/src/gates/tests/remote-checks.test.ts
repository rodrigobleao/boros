import { MAX_REMOTE_REFUSAL_DETAIL_CHARS, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_RUN,
  CALLS_THAT_COMPARE_WITH_PASSED_FILES,
  CALLS_UP_TO_THE_OFFER,
  TRUNK_UNDER_JUDGED_COMMIT_ASKED,
} from "../../testing/calls.ts";
import { FakeChecks, type RanCheck, tellOutcomeOfRanChecks } from "../../testing/checks.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  checks: { repository: "acme/shop", certain: ["mutation"] },
});
const checkedAtEveryStep = ProjectConfigSchema.parse({
  ...checked,
  checks: { repository: "acme/shop", certain: ["mutation"], everyStep: true },
});
const patient = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });

/** Works on one request of a project, with the checks at its remote answering as a test says. */
async function delivered(project = checked, checks = new FakeChecks(), policy = TEST_POLICY) {
  const app = testApplication({ project, checks, policy });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
  return { app, checks, kinds };
}

describe("the checks of a project that run where its remote is", () => {
  it("are not asked for a project that names none: nothing is taken to any remote", async () => {
    const { app, checks } = await delivered(TEST_PROJECT);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(checks.judged).toEqual([]);
    expect(app.world.log.filter((line) => line.startsWith("offer"))).toEqual([]);
  });

  it("judge the work after the gates of this machine passed, on the commit that was taken there", async () => {
    const { app, checks } = await delivered();
    expect((await statusOf(app, stream)).status).toBe("merged");
    const order = app.world.log.filter((line) => /^(gates|offer)/.test(line));
    expect(order).toEqual(["gates stream-1", "offer stream-1"]);
    expect(checks.judged).toEqual([expect.stringMatching(/^[0-9a-f]{40}$/), app.world.trunk]);
  });

  it("judge the candidate as it would be in the trunk, when the trunk moved while the stream was at work", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project: checked, checks });
    const { repository } = app.world.memory;
    const gates = app.world.onGates;
    // Other work enters the trunk while the gates of this machine judge the first candidate.
    app.world.onGates = (request) => {
      if (app.world.candidates.taken.length === 1 && repository.trunk === FakeWorld.commit(0)) {
        repository.land("notes.txt", "from elsewhere\n");
      }
      return gates(request);
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [candidate] = app.world.candidates.taken;
    const [judged] = checks.judged;
    if (!candidate || !judged) throw new Error("No candidate was judged.");
    expect(judged).not.toBe(candidate.commit);
    expect(app.world.candidates.offered[0]).toBe(judged);
    const files = repository.filesOf(judged);
    expect(files.get("notes.txt")).toBe("from elsewhere\n");
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([...repository.filesOf(candidate.commit).keys()]),
    );
  });

  it("are not asked when a gate of this machine refuses the work: nothing is taken to the remote", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project: checked, checks });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(checks.judged).toEqual([]);
    expect(app.world.log.filter((line) => line.startsWith("offer"))).toEqual([]);
  });

  it("send the work back to the agent when one refuses it, with its name and what it said", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () =>
      checks.judged.length === 1
        ? { kind: "failed", gate: "verify", detail: "2 tests failed" }
        : { kind: "passed" };
    const { app, kinds } = await delivered(
      checked,
      checks,
      PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } }),
    );

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    const [, again] = app.world.requests.filter((request) => request.purpose === "implement");
    expect(`${again?.brief.opening}\n${again?.brief.followUp}`).toContain("the check verify refused it");
    expect(`${again?.brief.opening}\n${again?.brief.followUp}`).toContain("2 tests failed");
    expect(checks.judged).toHaveLength(3);
  });

  it("are asked again like any gate when one refuses, unless the project says that one is certain", async () => {
    const flaky = new FakeChecks();
    flaky.onChecks = () =>
      flaky.judged.length === 1
        ? { kind: "failed", gate: "verify", detail: "timed out" }
        : { kind: "passed" };
    const asked = await delivered(checked, flaky, patient);
    expect(asked.kinds.filter((kind) => kind === "GatesAskedAgain")).toHaveLength(1);
    expect(asked.kinds).not.toContain("GatesFailed");

    const strict = new FakeChecks();
    strict.onChecks = () =>
      strict.judged.length === 1
        ? { kind: "failed", gate: "mutation", detail: "3 unnoticed" }
        : { kind: "passed" };
    const believed = await delivered(checked, strict, patient);
    expect(believed.kinds).not.toContain("GatesAskedAgain");
    expect(believed.kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
  });

  it.each<{ ran: readonly RanCheck[]; how: string }>([
    { ran: [], how: "no check was started for it." },
    { ran: [{ kind: "never-starts", name: "verify" }], how: "the check verify was never started." },
  ])(
    "stop the stream and blame nothing when they did not judge the work, and judge it when boros takes the stream up again: $how",
    async ({ ran, how }) => {
      const clock = handClock();
      const checks = new FakeChecks();
      let forge: "down" | "back" = "down";
      checks.onChecks = (commit) =>
        forge === "down" ? tellOutcomeOfRanChecks(commit, ran) : { kind: "passed" };
      const app = testApplication({ project: checked, checks, clock });
      await plan(app, stream, oneStep);
      await runPastPauses(app, clock);

      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
      const history = await historyOf(app, stream);
      const kinds = history.map((event) => event.body.type);
      expect(kinds).not.toContain("GatesFailed");
      expect(kinds).not.toContain("GatesAskedAgain");
      const detail = `The checks at the remote did not judge the commit ${checks.judged[0]}: ${how}`;
      expect(history.at(-1)?.body).toMatchObject({ type: "StreamParked", detail });

      forge = "back";
      clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
      await runUntilIdle(app);
      expect((await statusOf(app, stream)).status).toBe("merged");
      expect(app.world.requests.filter((request) => request.purpose === "implement")).toHaveLength(1);
      const judgedBeforeEntry = checks.judged.slice(0, -1);
      expect(judgedBeforeEntry).toHaveLength(4);
      expect(new Set(judgedBeforeEntry).size).toBe(2);
      expect(checks.judged.at(-1)).toBe(app.world.trunk);
    },
  );

  it("keep the first line and the end of what a check said, when it said more than a report holds", async () => {
    const checks = new FakeChecks();
    const long = `The check verify ended as failure.\n${"x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS)}the last words`;
    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: long });
    const app = testApplication({
      project: checked,
      checks,
      policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }),
    });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const failed = (await historyOf(app, stream))
      .map((event) => event.body)
      .find((body) => body.type === "GatesFailed");
    if (failed?.type !== "GatesFailed") throw new Error("The gates did not fail.");
    expect(failed.detail.endsWith("the last words")).toBe(true);
    expect(
      failed.detail.startsWith("The check verify ended as failure.\n[what came between is not shown]\nx"),
    ).toBe(true);
  });
});

/** A refusal counts at once, so that the round after it follows another run and takes another candidate. */
const believedAtOnce = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });

const readGreen = { kind: "read", verdict: "green" };
const CALLS_THAT_READ_TRUNK_AFTER_ENTRY = 1;
const PASSED_FILES_KEPT = 1;
const STEP_SEALED = 1;
const OFFER = CALLS_OF_A_RUN + CALLS_OF_A_LOCAL_ROUND + CALLS_UP_TO_THE_OFFER;
const CALLS_OF_A_ROUND = CALLS_OF_A_RUN + CALLS_OF_A_LOCAL_ROUND + CALLS_OF_A_REMOTE_REFUSAL;
const CALLS_ONCE_PASSED =
  PASSED_FILES_KEPT +
  STEP_SEALED +
  CALLS_THAT_COMPARE_WITH_PASSED_FILES +
  CALLS_FROM_THE_TRUNK_ON +
  CALLS_THAT_READ_TRUNK_AFTER_ENTRY;
const passing = {
  checks: "pass",
  calls: CALLS_OF_A_ROUND + CALLS_ONCE_PASSED,
  offers: [OFFER],
  judgments: [CALLS_OF_A_ROUND - TRUNK_UNDER_JUDGED_COMMIT_ASKED],
  keptAt: CALLS_OF_A_ROUND + PASSED_FILES_KEPT,
};
const refusedOnce = {
  checks: "refuse the first candidate",
  calls: 2 * CALLS_OF_A_ROUND + CALLS_ONCE_PASSED,
  offers: [OFFER, CALLS_OF_A_ROUND + OFFER],
  judgments: [1, 2].map((round) => round * CALLS_OF_A_ROUND - TRUNK_UNDER_JUDGED_COMMIT_ASKED),
  keptAt: 2 * CALLS_OF_A_ROUND + PASSED_FILES_KEPT,
};

/** The world and the checks of such work. The checks say the same of a commit every time they are asked. */
function checkedWorld(refusals: number) {
  const world = new FakeWorld();
  const checks = new FakeChecks();
  checks.onChecks = (commit) =>
    world.candidates.taken.slice(0, refusals).some((taken) => taken.commit === commit)
      ? { kind: "failed", gate: "verify", detail: "2 tests failed" }
      : { kind: "passed" };
  return { world, checks };
}

describe.each([passing, refusedOnce])(
  "the process dying at any call, with checks at the remote after every step that $checks",
  ({ calls, offers, judgments, keptAt }) => {
    const rounds = judgments.length;

    it("dies at every call that the work makes: none is left out", async () => {
      const app = testApplication({
        ...checkedWorld(rounds - 1),
        project: checkedAtEveryStep,
        policy: believedAtOnce,
      });
      const made = await callsIn(app, async (living) => {
        await plan(living, stream, oneStep);
        await runUntilIdle(living);
      });
      expect(made).toBe(calls);
    });

    it.each(everyDeath(calls))(
      "at call $atCall, $moment it took effect: a new process takes the stream to the trunk once, each round with one candidate",
      async (death) => {
        const store = new MemoryStore();
        const { world, checks } = checkedWorld(rounds - 1);
        const parts = { store, world, checks, project: checkedAtEveryStep, policy: believedAtOnce };
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await plan(dying.app, stream, oneStep);
        await Promise.race([runUntilIdle(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        await runUntilIdle(survivor);

        expect(await statusOf(survivor, stream)).toEqual({
          status: "merged",
          commit: world.trunk,
          trunk: readGreen,
        });
        expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
        const kinds = (await historyOf(survivor, stream)).map((event) => event.body.type);
        expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(rounds - 1);

        // A round that is carried out again reads the candidate it took the first time.
        const candidates = world.candidates.taken.map((taken) => taken.commit);
        expect(candidates).toHaveLength(rounds);
        expect(new Set(candidates).size).toBe(rounds);
        const diedAfter = (call: number | undefined) => death.atCall === call && death.moment === "after";
        const passWasNotKept = (round: number) =>
          round === rounds - 1 && death.atCall === keptAt && death.moment === "before";
        const judgedAgain = (round: number) =>
          diedAfter(judgments[round]) ||
          death.atCall === (round + 1) * CALLS_OF_A_ROUND ||
          passWasNotKept(round);
        const offeredAgain = (round: number) =>
          diedAfter(offers[round]) || death.atCall === judgments[round] || judgedAgain(round);
        expect(world.candidates.offered).toEqual(
          candidates.flatMap((commit, round) => (offeredAgain(round) ? [commit, commit] : [commit])),
        );
        const trunkReadLast = diedAfter(calls) ? [world.trunk, world.trunk] : [world.trunk];
        expect(checks.judged).toEqual([
          ...candidates.flatMap((commit, round) => (judgedAgain(round) ? [commit, commit] : [commit])),
          ...trunkReadLast,
        ]);
      },
    );
  },
);
