import { type GateOutcome, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_STEP,
  CALLS_THAT_COMPARE_WITH_PASSED_FILES,
} from "../../testing/calls.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import { remotelyChecked } from "../remote-checks.ts";

const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});
const checkedAtEveryStep = ProjectConfigSchema.parse({
  ...checked,
  checks: { repository: "acme/shop", everyStep: true },
});
const asksAgainOnce = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 1 } });

function worldWithTrunkMovedDuringGates(): FakeWorld {
  const world = new FakeWorld();
  const { repository } = world.memory;
  const gates = world.onGates;
  world.onGates = (request) => {
    if (repository.trunk === FakeWorld.commit(0)) repository.land("notes.txt", "from elsewhere\n");
    return gates(request);
  };
  return world;
}

async function roundsThatPassed(app: ReturnType<typeof testApplication>) {
  const bodies = (await historyOf(app, stream)).map((event) => event.body);
  return bodies.filter((body) => body.type === "GatesPassed");
}

async function commitOfLastSeal(app: ReturnType<typeof testApplication>) {
  const bodies = (await historyOf(app, stream)).map((event) => event.body);
  return bodies.flatMap((body) => (body.type === "StepSealed" ? [body.commit] : [])).at(-1);
}

async function kindsOf(app: ReturnType<typeof testApplication>) {
  return (await historyOf(app, stream)).map((event) => event.body.type);
}

describe("the files of a stream that the remote checks already passed", () => {
  it("are not sent there again when the trunk had moved before the checks, and the rebase leaves the files that were judged", async () => {
    const checks = new FakeChecks();
    const world = worldWithTrunkMovedDuringGates();
    const app = testApplication({ project: checked, checks, world });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await kindsOf(app)).toContain("StreamRebased");
    const [judged, ...later] = checks.judged;
    if (!judged) throw new Error("Nothing was judged.");
    expect(later).toEqual([world.trunk]);
    expect(world.candidates.offered).toEqual([judged]);
    expect(judged).not.toBe(world.trunk);
    expect(world.memory.repository.filesOf(judged)).toEqual(world.memory.repository.filesOf(world.trunk));
  });

  it("are judged by the gates of this machine after the rebase, and the round says that the remote checks passed", async () => {
    const world = worldWithTrunkMovedDuringGates();
    const app = testApplication({ project: checked, world });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(world.log.filter((line) => /^(gates|offer)/.test(line))).toEqual([
      "gates stream-1",
      "offer stream-1",
      "gates stream-1",
    ]);
    const [ofStep, rebased] = world.candidates.taken.map(({ commit }) => commit);
    const passed = await roundsThatPassed(app);
    expect(passed).toMatchObject([
      { purpose: "step", commit: ofStep },
      { purpose: "change", commit: await commitOfLastSeal(app), remote: true },
      { purpose: "integration", commit: rebased, remote: true },
    ]);
    expect(passed[0]).not.toHaveProperty("remote");
  });

  it("are sent there with what the trunk brought when it moved with other files after the checks passed", async () => {
    const checks = new FakeChecks();
    const world = new FakeWorld();
    const { repository } = world.memory;
    checks.onChecks = () => {
      if (checks.judged.length === 1) repository.land("notes.txt", "from elsewhere\n");
      return { kind: "passed" };
    };
    const app = testApplication({ project: checked, checks, world });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [before, after, ...later] = checks.judged;
    if (!before || !after) throw new Error("The checks were not asked twice before the entry.");
    expect(later).toEqual([world.trunk]);
    expect(world.candidates.offered).toEqual([before, after]);
    expect(repository.filesOf(before).has("notes.txt")).toBe(false);
    expect(repository.filesOf(after).get("notes.txt")).toBe("from elsewhere\n");
  });

  it("are not sent there again for a second step that leaves them as they are, when every step is judged there", async () => {
    const checks = new FakeChecks();
    const world = new FakeWorld();
    const file = `src/${stream}.ts`;
    let written: string | undefined;
    world.onRun = ({ workspace }) => {
      written ??= world.memory.read(workspace.path, file);
      world.memory.write(workspace.path, file, written ?? "");
      return DONE;
    };
    const app = testApplication({ project: checkedAtEveryStep, checks, world });
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await roundsThatPassed(app)).toMatchObject([
      { purpose: "step", remote: true },
      { purpose: "step", remote: true },
      { purpose: "change", remote: true },
    ]);
    expect(world.candidates.taken).toHaveLength(2);
    expect(checks.judged).toEqual([world.candidates.taken[0]?.commit, world.trunk]);
  });

  it("are asked about again after a refusal, in the round that asks again about the same files", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () =>
      checks.judged.length === 1
        ? { kind: "failed", gate: "verify", detail: "timed out" }
        : { kind: "passed" };
    const app = testApplication({ project: checked, checks, policy: asksAgainOnce });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await kindsOf(app)).toContain("GatesAskedAgain");
    expect(app.world.requests.filter(({ purpose }) => purpose === "implement")).toHaveLength(1);
    const [refused, passed, ...later] = checks.judged;
    if (!refused || !passed) throw new Error("The checks were not asked twice before the entry.");
    expect(later).toEqual([app.world.trunk]);
    const { repository } = app.world.memory;
    expect(repository.filesOf(passed)).toEqual(repository.filesOf(refused));
  });
});

const refusal: GateOutcome = { kind: "failed", gate: "verify", detail: "2 tests failed" };
const unjudged: GateOutcome = { kind: "could_not_run", gate: "verify", detail: "no machine" };

describe("one question to the remote checks", () => {
  it("answers `passed` for files that passed, asked again and again, and asks the forge once", async () => {
    const checks = new FakeChecks();
    const app = testApplication({ project: checked, checks });
    await app.world.prepare(checked, stream);
    const asked = () => remotelyChecked(app, checked, stream, app.world.trunk);

    expect([await asked(), await asked(), await asked()]).toEqual([
      { kind: "passed", trunkUnder: app.world.trunk },
      { kind: "passed" },
      { kind: "passed" },
    ]);
    expect(checks.judged).toEqual([app.world.trunk]);
    expect(app.world.candidates.offered).toEqual([app.world.trunk]);
  });

  it.each([
    { after: "a refusal", first: refusal, told: { ...refusal, trunkUnder: FakeWorld.commit(0) } },
    { after: "a check that did not judge", first: unjudged, told: unjudged },
  ])("leaves nothing behind after $after: the same files are asked about again", async ({ first, told }) => {
    const checks = new FakeChecks();
    checks.onChecks = () => (checks.judged.length === 1 ? first : { kind: "passed" });
    const app = testApplication({ project: checked, checks });
    const { trunk } = app.world;
    await app.world.prepare(checked, stream);

    expect(await remotelyChecked(app, checked, stream, trunk)).toEqual(told);
    expect(await remotelyChecked(app, checked, stream, trunk)).toEqual({ kind: "passed", trunkUnder: trunk });
    expect(checks.judged).toEqual([trunk, trunk]);
  });

  it("leaves nothing behind when the question itself failed: the same files are asked about again", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () => {
      if (checks.judged.length === 1) throw new Error("The forge is away.");
      return { kind: "passed" };
    };
    const app = testApplication({ project: checked, checks });
    const { trunk } = app.world;
    await app.world.prepare(checked, stream);

    await expect(remotelyChecked(app, checked, stream, trunk)).rejects.toThrow("The forge is away.");
    expect(await remotelyChecked(app, checked, stream, trunk)).toEqual({ kind: "passed", trunkUnder: trunk });
    expect(checks.judged).toEqual([trunk, trunk]);
  });
});

const REBASED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS =
  CALLS_OF_A_STEP +
  CALLS_OF_A_REMOTE_PASS +
  REBASED +
  CALLS_OF_A_LOCAL_ROUND +
  CALLS_THAT_COMPARE_WITH_PASSED_FILES +
  CALLS_FROM_THE_TRUNK_ON +
  TRUNK_READ_AFTER_ENTRY;

describe("the process dying at any call, while a stream is rebased to files that passed", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const world = worldWithTrunkMovedDuringGates();
    const made = await callsIn(testApplication({ project: checked, world }), async (living) => {
      await plan(living, stream, oneStep);
      await runUntilIdle(living);
    });
    expect(made).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process takes the stream to the trunk, and one commit alone was judged before",
    async (death) => {
      const world = worldWithTrunkMovedDuringGates();
      const parts = { store: new MemoryStore(), world, checks: new FakeChecks(), project: checked };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "read", verdict: "green" },
      });
      expect(await roundsThatPassed(survivor)).toMatchObject([
        { purpose: "step" },
        { purpose: "change", remote: true },
        { purpose: "integration", remote: true },
      ]);
      const [offered] = world.candidates.offered;
      expect(new Set(world.candidates.offered).size).toBe(1);
      expect(new Set(parts.checks.judged)).toEqual(new Set([offered, world.trunk]));
    },
  );
});
