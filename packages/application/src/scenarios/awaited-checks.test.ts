import {
  EffectIdSchema,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MS_PER_MINUTE,
  type Plan,
  PolicySchema,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import type { PendingEffect } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { dispatch } from "../service/dispatch.ts";
import { runUntilIdle, startReadyStreams } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_THAT_COMPARE_WITH_PASSED_FILES,
} from "../testing/calls.ts";
import { FakeChecks } from "../testing/checks.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import {
  FakeWorld,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", certain: ["mutation"], everyStep: true },
});
const FOLDER = `memory://${stream}`;
const WRITTEN_BY_A_GATE = "written-by-a-gate.txt";

async function onlyPending(app: TestApplication): Promise<PendingEffect> {
  const [only, ...others] = await app.store.transaction((tx) => tx.pendingEffects());
  if (!only || others.length > 0) throw new Error("The stream does not wait for one thing.");
  return only;
}

/**
 * Takes a stream to where the gates of this machine passed and only the checks at the remote are
 * left: its run ended, its round took a candidate, and a gate wrote a file in the workspace and
 * passed. Answers the candidate that those gates judged.
 */
async function passedHere(app: TestApplication, steps: Plan = oneStep) {
  await plan(app, stream, steps);
  await startReadyStreams(app);
  await dispatch(app, await onlyPending(app));
  app.world.onGates = () => {
    app.world.memory.write(FOLDER, WRITTEN_BY_A_GATE, "nobody was shown this\n");
    return { kind: "passed" };
  };
  await dispatch(app, await onlyPending(app));
  const [taken, ...others] = app.world.candidates.taken;
  if (!taken || others.length > 0) throw new Error("The round did not take one candidate.");
  return taken.commit;
}

const kindsOf = async (app: TestApplication) => (await historyOf(app, stream)).map(({ body }) => body.type);

describe("a stream whose gates passed on this machine, waiting for the checks at the remote", () => {
  it("is told how they ended, on the very commit that those gates judged and nothing written since, and goes on", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project: checked, checks });
    const candidate = await passedHere(app);
    expect(await onlyPending(app)).toMatchObject({ effect: { kind: "AwaitChecks", purpose: "step" } });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect((await kindsOf(app)).slice(-9)).toEqual([
      "RunSucceeded",
      "ChecksAwaited",
      "GatesPassed",
      "StepSealed",
      "ChecksAwaited",
      "GatesPassed",
      "ChangeAssessed",
      "StreamMerged",
      "TrunkPassed",
    ]);
    const { repository } = app.world.memory;
    expect(checks.judged).toEqual([candidate, app.world.trunk]);
    expect(app.world.candidates.offered).toEqual([candidate]);
    expect(repository.filesOf(candidate).has(WRITTEN_BY_A_GATE)).toBe(false);
    expect(repository.filesOf(app.world.trunk).has(WRITTEN_BY_A_GATE)).toBe(false);
    // No gate of this machine runs again for them.
    expect(app.world.rounds).toHaveLength(1);
  });

  it("goes back to the gates of this machine when a check refuses, and is told no more than a report holds", async () => {
    const checks = new FakeChecks();
    const heading = "The check verify ended as failure.\n";
    checks.onChecks = () => ({
      kind: "failed",
      gate: "verify",
      detail: `${heading}${"x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS)}the last words`,
    });
    const app = testApplication({ project: checked, checks });
    await passedHere(app);
    await dispatch(app, await onlyPending(app));

    const last = (await historyOf(app, stream)).at(-1)?.body;
    if (last?.type !== "GatesAskedAgain") throw new Error("The gates were not asked again.");
    expect(last).toMatchObject({ purpose: "step", gate: "verify" });
    expect(last.detail).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(last.detail.startsWith(`${heading}[what came between is not shown]\nx`)).toBe(true);
    expect(last.detail.endsWith("the last words")).toBe(true);
    expect(await onlyPending(app)).toMatchObject({ effect: { kind: "RunGates", purpose: "step" } });
  });

  it("is not asked again about a check that the project says is certain", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () => ({ kind: "failed", gate: "mutation", detail: "3 unnoticed" });
    const app = testApplication({ project: checked, checks });
    await passedHere(app);
    await dispatch(app, await onlyPending(app));

    expect((await kindsOf(app)).slice(-3)).toEqual(["ChecksAwaited", "GatesFailed", "StepRetryGranted"]);
  });

  it("goes on without them when its project names no checks any more", async () => {
    const store = new MemoryStore();
    const world = new FakeWorld();
    await passedHere(testApplication({ store, world, project: checked }));
    const checks = new FakeChecks();
    const app = testApplication({
      store,
      world,
      checks,
      ids: sequentialIds("second"),
      project: TEST_PROJECT,
    });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect(checks.judged).toEqual([]);
    expect(world.candidates.offered).toEqual([]);
  });

  it("finishes that wait when its project does not ask after every step any more, and is asked about no more once it is sealed", async () => {
    const parts = { store: new MemoryStore(), world: new FakeWorld(), checks: new FakeChecks() };
    const candidate = await passedHere(testApplication({ ...parts, project: checked }));
    const project = ProjectConfigSchema.parse({ ...checked, checks: { repository: "acme/shop" } });
    const app = testApplication({ ...parts, project, ids: sequentialIds("second") });
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(parts.checks.judged).toEqual([candidate, parts.world.trunk]);
    expect(parts.world.candidates.offered).toEqual([candidate]);
    expect(parts.world.rounds).toHaveLength(1);
  });

  it("asks for the checks alone, with the same files as a new commit, each time it is taken up again after a forge that judged nothing", async () => {
    const clock = handClock();
    const checks = new FakeChecks();
    let forge: "down" | "back" = "down";
    checks.onChecks = () => {
      if (forge === "down") throw new Error("No check was started for the commit.");
      return { kind: "passed" };
    };
    const app = testApplication({ project: checked, checks, clock });
    const candidate = await passedHere(app);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });

    forge = "back";
    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.rounds).toHaveLength(1);
    // Three tries about the candidate, three about a commit that the forge had never seen, and one about another.
    const [renewed, fresh] = [checks.judged[3], checks.judged[6]];
    if (!renewed || !fresh) throw new Error("The checks were not asked again.");
    const judgedBeforeEntry = checks.judged.slice(0, -1);
    expect(judgedBeforeEntry).toEqual([candidate, candidate, candidate, renewed, renewed, renewed, fresh]);
    expect(new Set(judgedBeforeEntry).size).toBe(3);
    expect(checks.judged.at(-1)).toBe(app.world.trunk);
    const { repository } = app.world.memory;
    expect(repository.filesOf(renewed)).toEqual(repository.filesOf(candidate));
    expect(repository.filesOf(fresh)).toEqual(repository.filesOf(candidate));
  });

  it("has the work of a later step judged on its own candidate again, though the stream was taken up again before", async () => {
    const clock = handClock();
    const checks = new FakeChecks();
    checks.onChecks = () => {
      if (checks.judged.length <= 3) throw new Error("No check was started for the commit.");
      return { kind: "passed" };
    };
    const app = testApplication({ project: checked, checks, clock });
    await passedHere(app, twoSteps);
    await runPastPauses(app, clock);
    clock.advance(TEST_POLICY.revisit.afterMinutes * MS_PER_MINUTE);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [, second, ...others] = app.world.candidates.taken;
    expect(others).toEqual([]);
    expect(checks.judged).toHaveLength(6);
    expect(checks.judged.slice(-2)).toEqual([second?.commit, app.world.trunk]);
  });

  it("has the same files judged as a new commit when no candidate is kept any more", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project: checked, checks });
    const candidate = await passedHere(app);
    app.world.keptCandidate = async () => undefined;
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [judged, ...others] = checks.judged;
    if (!judged) throw new Error("Nothing was judged.");
    expect(others).toEqual([app.world.trunk]);
    expect(judged).not.toBe(candidate);
    const { repository } = app.world.memory;
    expect(repository.filesOf(judged)).toEqual(repository.filesOf(candidate));
  });

  it("leaves its place to another stream, and has no work of this machine to be kept or stopped", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
    const app = testApplication({ project: checked, policy });
    await passedHere(app);
    const waiting = await onlyPending(app);
    const other = StreamIdSchema.parse("stream-2");
    await plan(app, other, oneStep);

    expect(await startReadyStreams(app)).toBe(1);
    expect((await statusOf(app, other)).status).toBe("running");
    expect(await statusOf(app, stream)).toMatchObject({ status: "verifying", awaits: "checks" });

    // Gates and a run that go on under the name of its effect are of nobody: nothing waits for them.
    const ref = { stream, id: EffectIdSchema.parse(waiting.id) };
    app.world.left = [
      { kind: "gates", ref },
      { kind: "run", ref },
    ];
    expect(await stopStrays(app)).toBe(2);
  });
});

const STEP_SEALED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS_WITH_TRUNK_READ_AFTER_ENTRY =
  CALLS_OF_A_REMOTE_PASS +
  STEP_SEALED +
  CALLS_THAT_COMPARE_WITH_PASSED_FILES +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;

describe("the process dying at any call, while a stream waits for the checks at the remote", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ project: checked });
    await passedHere(app);
    expect(await callsIn(app, runUntilIdle)).toBe(CALLS_WITH_TRUNK_READ_AFTER_ENTRY);
  });

  it.each(everyDeath(CALLS_WITH_TRUNK_READ_AFTER_ENTRY))(
    "at call $atCall, $moment it took effect: a new process asks about the same commit and takes the stream to the trunk once",
    async (death) => {
      const parts = { store: new MemoryStore(), world: new FakeWorld(), checks: new FakeChecks() };
      const first = testApplication({ ...parts, project: checked, ids: sequentialIds("first") });
      const candidate = await passedHere(first);
      const dying = mortal(first, death);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, project: checked, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: parts.world.trunk,
        trunk: { kind: "read", verdict: "green" },
      });
      expect(new Set(parts.checks.judged)).toEqual(new Set([candidate, parts.world.trunk]));
      expect(new Set(parts.world.candidates.offered)).toEqual(new Set([candidate]));
      const passed = (await historyOf(survivor, stream)).flatMap(({ body }) =>
        body.type === "GatesPassed" ? [body] : [],
      );
      expect(passed).toMatchObject([
        { purpose: "step", commit: candidate, remote: true },
        { purpose: "change", commit: parts.world.trunk, remote: true },
      ]);
      expect(parts.world.rounds).toHaveLength(1);
    },
  );
});
