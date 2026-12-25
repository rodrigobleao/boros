import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { handClock, sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  checks: { repository: "acme/shop", certain: ["mutation"] },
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
    expect(checks.judged).toHaveLength(1);
    expect(checks.judged[0]).toMatch(/^[0-9a-f]{40}$/);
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
    expect(checks.judged).toHaveLength(2);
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

  it("stop the stream and blame nothing when they did not judge the work, and judge it when boros takes the stream up again", async () => {
    const clock = handClock();
    const checks = new FakeChecks();
    const down = "The checks at the remote did not judge the commit: no check was started for it.";
    let forge: "down" | "back" = "down";
    checks.onChecks = () => {
      if (forge === "down") throw new Error(down);
      return { kind: "passed" };
    };
    const app = testApplication({ project: checked, checks, clock });
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    const history = await historyOf(app, stream);
    const kinds = history.map((event) => event.body.type);
    expect(kinds).not.toContain("GatesFailed");
    expect(kinds).not.toContain("GatesAskedAgain");
    expect(history.at(-1)?.body).toMatchObject({ type: "StreamParked", detail: down });

    forge = "back";
    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    // The agent was asked for the work once: no attempt was spent on checks that did not judge it.
    expect(app.world.requests.filter((request) => request.purpose === "implement")).toHaveLength(1);
    // The first round asked three times and the one after it once, each with a candidate of its own.
    // The files and the trunk were the same, so it was always one commit, which the forge judged by then.
    expect(app.world.candidates.taken).toHaveLength(2);
    expect(checks.judged).toHaveLength(4);
    expect(new Set(checks.judged).size).toBe(1);
  });

  it("keep the first line and the end of what a check said, when it said more than a report holds", async () => {
    const checks = new FakeChecks();
    const long = `The check verify ended as failure.\n${"x".repeat(5_000)}the last words`;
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

/**
 * The work on one step of a project with checks at its remote, and where in its calls to the
 * outside world each round of gates offers its candidate and asks the checks about it.
 *
 * A round is: the workspace made ready, the run, the candidate, the gates of this machine, the
 * candidate put on the trunk, the offer and the checks. When the checks pass, the commit, the trunk
 * and the notice follow. When they refuse the first candidate, a second round comes first, the
 * same seven calls again.
 */
const passing = { checks: "pass", calls: 10, offers: [6], judgments: [7] };
const refusedOnce = { checks: "refuse the first candidate", calls: 17, offers: [6, 13], judgments: [7, 14] };

/** The world and the checks of such work. The checks say the same of a commit every time they are asked. */
function checkedWorld(refusals: number) {
  const world = new FakeWorld();
  const checks = new FakeChecks();
  checks.onChecks = (commit) =>
    world.candidates.taken.findIndex((taken) => world.candidates.commitOnTrunkOf(taken.commit) === commit) <
    refusals
      ? { kind: "failed", gate: "verify", detail: "2 tests failed" }
      : { kind: "passed" };
  return { world, checks };
}

describe.each([passing, refusedOnce])(
  "the process dying at any call, with checks at the remote that $checks",
  ({ calls, offers, judgments }) => {
    const rounds = judgments.length;

    it("dies at every call that the work makes: none is left out", async () => {
      const app = testApplication({ ...checkedWorld(rounds - 1), project: checked, policy: believedAtOnce });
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
        const parts = { store, world, checks, project: checked, policy: believedAtOnce };
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await plan(dying.app, stream, oneStep);
        await Promise.race([runUntilIdle(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        await runUntilIdle(survivor);

        expect(await statusOf(survivor, stream)).toEqual({ status: "merged", commit: world.trunk });
        expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
        const kinds = (await historyOf(survivor, stream)).map((event) => event.body.type);
        expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(rounds - 1);

        // A round that is carried out again reads the candidate it took the first time.
        const candidates = world.candidates.taken.map((taken) => taken.commit);
        expect(candidates).toHaveLength(rounds);
        expect(new Set(candidates).size).toBe(rounds);
        const onTrunk = candidates.map((candidate) => world.candidates.commitOnTrunkOf(candidate));
        expect(new Set([...candidates, ...onTrunk]).size).toBe(2 * rounds);
        // Its commit on the trunk is offered again only by a process that finds its round still to be reported,
        // and judged again only when the first answer reached nobody and was a refusal. The last round is the
        // one that passes: its commit then stands passed at the remote, and is neither offered nor judged again.
        const died = (call: number | undefined, moment: "before" | "after") =>
          death.atCall === call && death.moment === moment;
        const judgedAgain = (round: number) => died(judgments[round], "after") && round < rounds - 1;
        const offeredAgain = (round: number) =>
          died(offers[round], "after") || died(judgments[round], "before") || judgedAgain(round);
        expect(world.candidates.offered).toEqual(
          onTrunk.flatMap((commit, round) => (offeredAgain(round) ? [commit, commit] : [commit])),
        );
        expect(checks.judged).toEqual(
          onTrunk.flatMap((commit, round) => (judgedAgain(round) ? [commit, commit] : [commit])),
        );
      },
    );
  },
);

describe("a project file that names checks at its remote", () => {
  it("has an hour for them, two more runs of a check that was not judged and no check that is certain, unless it says otherwise", () => {
    const plain = ProjectConfigSchema.parse({ ...TEST_PROJECT, remote, checks: { repository: "acme/shop" } });
    expect(plain.checks).toEqual({ repository: "acme/shop", timeoutMinutes: 60, reruns: 2, certain: [] });
    const never = { ...TEST_PROJECT, remote, checks: { repository: "acme/shop", reruns: 0 } };
    expect(ProjectConfigSchema.parse(never).checks?.reruns).toBe(0);
    const most = { ...TEST_PROJECT, remote, checks: { repository: "acme/shop", reruns: 5 } };
    expect(ProjectConfigSchema.parse(most).checks?.reruns).toBe(5);
  });

  it("says what is missing when it names no program that hands over the secret", () => {
    const bare = { ...TEST_PROJECT, remote: { url: remote.url }, checks: { repository: "acme/shop" } };
    expect(ProjectConfigSchema.safeParse(bare).error?.issues).toEqual([
      {
        code: "custom",
        path: ["checks"],
        message:
          "A project with checks at its remote names the program that hands over its secret, in remote.credentials.",
      },
    ]);
  });

  it.each([
    [
      "no program that hands over the secret",
      { remote: { url: remote.url }, checks: { repository: "acme/shop" } },
    ],
    ["no remote at all", { checks: { repository: "acme/shop" } }],
    ["a repository that is no repository of GitHub", { remote, checks: { repository: "shop" } }],
    ["no time at all", { remote, checks: { repository: "acme/shop", timeoutMinutes: 0 } }],
    ["more than four hours", { remote, checks: { repository: "acme/shop", timeoutMinutes: 241 } }],
    ["fewer runs than none", { remote, checks: { repository: "acme/shop", reruns: -1 } }],
    ["more than five more runs", { remote, checks: { repository: "acme/shop", reruns: 6 } }],
    ["a part of a run", { remote, checks: { repository: "acme/shop", reruns: 1.5 } }],
    ["a key it does not know", { remote, checks: { repository: "acme/shop", branch: "main" } }],
  ])("is refused with %s", (_what, more) => {
    expect(ProjectConfigSchema.safeParse({ ...TEST_PROJECT, ...more }).success).toBe(false);
  });
});
