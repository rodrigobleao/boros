import { EffectIdSchema, InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../../agent/work.ts";
import type { Application } from "../../ports.ts";
import type { ProjectConfig } from "../../project/project.ts";
import type { Look } from "../../reports/look.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  DAY,
  id,
  improving,
  measured,
  NOTHING,
  opened,
  PARKED,
  proposal,
  REFUSED,
  START_MS,
} from "../../testing/proposing.ts";
import { historyOf, oneStep, plan } from "../../testing/requests.ts";
import { propose } from "../propose.ts";

/** What every run of a proposer consumes in these tests: unlike what any other run does. */
const USAGE = {
  ...NO_USAGE,
  inputTokens: 4_000,
  cacheReadTokens: 2_000,
  outputTokens: 300,
  costMicroUsd: 70_000,
  durationMs: 9_000,
  turns: 5,
};

const looksOf = (app: Pick<Application, "store">, project: ProjectConfig) =>
  app.store.transaction((tx) => tx.looksOf({ organization: project.organization, project: project.id }));

/** The look that a run of the day of these tests is recorded as. */
function look(run: string, ending: Look["ending"], streams: string[] = [], recordedAt = START_MS): Look {
  return {
    run: EffectIdSchema.parse(run),
    organization: TEST_PROJECT.organization,
    project: TEST_PROJECT.id,
    recordedAt: InstantSchema.parse(recordedAt),
    usage: USAGE,
    ending,
    opened: streams.map(id),
  };
}

const FIRST = `propose-${DAY}-0-1`;
const SECOND = `propose-${DAY}-0-2`;

/** An application whose log tells of a stream that its gate parked, and whose proposer consumes `USAGE`. */
async function looking(improve: object = {}, proposals: unknown[] = []) {
  const measuring = await measured(improve, proposals);
  measuring.app.world.usage = USAGE;
  return measuring;
}

describe("every run of a look at a project", () => {
  it("is recorded with what it consumed and the streams that it opened", async () => {
    const { app, project } = await looking({}, [proposal("one", [PARKED])]);
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(await looksOf(app, project)).toEqual([look(FIRST, "answered", ["improve-one"])]);
  });

  it("is recorded when every proposal was dropped, with no stream", async () => {
    const { app, project } = await looking({}, [proposal("one", ["no fact says this at all"])]);
    expect((await propose(app, project)).opened).toEqual([]);
    expect(await looksOf(app, project)).toEqual([look(FIRST, "answered")]);
  });

  it("is recorded when its answer is not the one asked", async () => {
    const { app, project } = await looking();
    app.world.onPropose = () => ({ ideas: "Fix the tests." });
    expect((await propose(app, project)).problems).toHaveLength(1);
    expect(await looksOf(app, project)).toEqual([look(FIRST, "answered")]);
  });

  it("is recorded when it failed", async () => {
    const { app, project } = await looking();
    app.world.onPropose = () => ({ kind: "failed", why: "It broke." });
    await propose(app, project);
    expect(await looksOf(app, project)).toEqual([look(FIRST, "failed")]);
  });

  it("is recorded when its runtime could not take the work, and so is the run that follows it", async () => {
    const { app, project, clock } = await looking();
    const until = START_MS + 60_000;
    app.world.onPropose = (request) =>
      request.attempt === 1
        ? { kind: "postponed", why: "Out of quota.", until }
        : { proposals: [proposal("one", [REFUSED])] };

    await propose(app, project);
    clock.advance(1_000);
    await propose(app, project);
    expect(await looksOf(app, project)).toEqual([look(FIRST, "postponed")]);

    clock.advance(59_000);
    expect(await propose(app, project)).toEqual(opened("improve-one"));
    expect(await looksOf(app, project)).toEqual([
      look(FIRST, "postponed"),
      look(SECOND, "answered", ["improve-one"], until),
    ]);
  });

  it("is recorded once when it is found again on the next call, as it was the first time", async () => {
    const { app, project, clock, asked } = await looking({}, []);
    expect(await propose(app, project)).toEqual(NOTHING);
    clock.advance(1_000);
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(asked()).toHaveLength(1);
    expect(await looksOf(app, project)).toEqual([look(FIRST, "answered")]);
  });

  it("opens nothing when its answer, read again once it was recorded, quotes a fact that came later", async () => {
    const later = "2 streams, 1 in the trunk";
    const { app, project } = await looking({}, [proposal("one", [later])]);
    expect((await propose(app, project)).opened).toEqual([]);
    await plan(app, id("broken-too"), oneStep);
    await runUntilIdle(app);

    expect(await propose(app, project)).toEqual({
      opened: [],
      problems: [`No proposal was opened: the answer of ${FIRST} was taken already.`],
    });
    expect(await looksOf(app, project)).toEqual([look(FIRST, "answered")]);
    expect(await historyOf(app, id("improve-one"))).toEqual([]);
  });
});

describe("a look at a project that runs nothing", () => {
  it("records nothing: for a project that does not say improve, past its counts, or when nothing went wrong", async () => {
    const { app, project } = await looking({ perDay: 1, open: 4 }, [proposal("one", [PARKED])]);
    expect(await propose(app, TEST_PROJECT)).toEqual(NOTHING);
    expect(await looksOf(app, project)).toEqual([]);

    await propose(app, project);
    expect(await propose(app, project)).toEqual(NOTHING);
    expect(await looksOf(app, project)).toHaveLength(1);

    const calm = improving();
    const quiet = testApplication({ project: calm });
    expect(await propose(quiet, calm)).toEqual(NOTHING);
    expect(await looksOf(quiet, calm)).toEqual([]);
  });
});

describe("the process dying while a look is recorded", () => {
  const one = [proposal("one", [PARKED])];

  /** Two calls of a look: the first run fails, and the second one answers. */
  const twice = async (app: Parameters<typeof propose>[0], project: ProjectConfig) => {
    await propose(app, project);
    await propose(app, project);
  };

  it("dies at the two calls that it makes outside: the start of each run of the proposer", async () => {
    const { app, project } = await looking({}, one);
    app.world.onPropose = (request) =>
      request.attempt === 1 ? { kind: "failed", why: "It broke." } : { proposals: one };
    expect(await callsIn(app, (living) => twice(living, project))).toBe(2);
  });

  it.each(everyDeath(2))(
    "at call $atCall, $moment it took effect: each run has one look, and the look that opened names the streams there are",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const project = improving();
      const clock = handClock(START_MS);
      const born = (ids: string) =>
        testApplication({ store, world, project, clock, ids: sequentialIds(ids) });
      const before = born("before");
      world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
      await plan(before, id("broken"), oneStep);
      await runUntilIdle(before);
      world.usage = USAGE;
      world.onPropose = (request) =>
        request.attempt === 1 ? { kind: "failed", why: "It broke." } : { proposals: one };

      const dying = mortal(born("first"), death);
      await Promise.race([twice(dying.app, project), dying.died]);
      await dying.atRest();

      const survivor = born("second");
      expect(await stopStrays(survivor)).toBe(0);
      await twice(survivor, project);
      expect(await propose(survivor, project)).toEqual(NOTHING);

      const runs = world.requests.filter((request) => request.purpose === "propose").map(({ run }) => run.id);
      const looks = await looksOf(survivor, project);
      expect(looks.map((each) => each.run)).toEqual([...new Set(runs)]);
      expect(looks.map(({ run, ending, opened }) => ({ run, ending, opened }))).toEqual([
        { run: FIRST, ending: "failed", opened: [] },
        { run: SECOND, ending: "answered", opened: ["improve-one"] },
      ]);
      const own = new Set(store.allEvents().map((event) => event.meta.stream));
      expect([...own].filter((stream) => stream.startsWith("improve-"))).toEqual(["improve-one"]);
      expect(await historyOf(survivor, id("improve-one"))).toHaveLength(1);
    },
  );
});
