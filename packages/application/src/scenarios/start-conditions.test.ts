import {
  CommitIdSchema,
  PolicyHashSchema,
  PolicySchema,
  type StartConditions,
  type StreamEvent,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, open, statusOf, stream } from "../testing/requests.ts";

const EVERY_KIND_OF_START = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "fake", model: "diagnoser" },
    rescue: { runtime: "fake", model: "strongest" },
    review: { runtime: "fake", model: "reader" },
  },
});

const FIRST: StartConditions = {
  policyHash: PolicyHashSchema.parse("0123456789abcdef"),
  borosCommit: CommitIdSchema.parse("a".repeat(40)),
};
const SECOND: StartConditions = {
  policyHash: PolicyHashSchema.parse("fedcba9876543210"),
  borosCommit: CommitIdSchema.parse("b".repeat(40)),
};

const STARTS: ReadonlySet<StreamEvent["type"]> = new Set<StreamEvent["type"]>([
  "PlanningStarted",
  "RunStarted",
  "DiagnosisStarted",
  "ChangeAssessed",
]);

const EVERY_START_IN_ORDER = [
  "PlanningStarted",
  "RunStarted",
  "DiagnosisStarted",
  "RunStarted",
  "ChangeAssessed",
];

function worldWhoseFirstRunGivesUp(): FakeWorld {
  const world = new FakeWorld();
  world.onRun = ({ attempt }) =>
    attempt === 1 ? { kind: "failed", why: "it does not build" } : { kind: "succeeded", summary: "done" };
  world.onChange = () => ({ paths: ["package.json"], lines: 1 });
  return world;
}

function conditionsSaidByStarts(history: readonly StoredEvent[]) {
  return history
    .filter(({ body }) => STARTS.has(body.type))
    .map(({ body }) => ({
      type: body.type,
      ...("policyHash" in body ? { policyHash: body.policyHash } : {}),
      ...("borosCommit" in body ? { borosCommit: body.borosCommit } : {}),
    }));
}

async function startsRecordedUnder(startConditions?: StartConditions) {
  const app = testApplication({
    world: worldWhoseFirstRunGivesUp(),
    policy: EVERY_KIND_OF_START,
    ...(startConditions === undefined ? {} : { startConditions }),
  });
  await open(app, stream);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return conditionsSaidByStarts(await historyOf(app, stream));
}

describe("the conditions that an application starts work under", () => {
  it("are recorded by every planning, run, diagnosis and review, each application its own", async () => {
    expect(await startsRecordedUnder(FIRST)).toEqual(
      EVERY_START_IN_ORDER.map((type) => ({
        type,
        policyHash: "0123456789abcdef",
        borosCommit: "a".repeat(40),
      })),
    );
    expect(await startsRecordedUnder(SECOND)).toEqual(
      EVERY_START_IN_ORDER.map((type) => ({
        type,
        policyHash: "fedcba9876543210",
        borosCommit: "b".repeat(40),
      })),
    );
  });

  it("are left out of every start when the application says none", async () => {
    expect(await startsRecordedUnder()).toEqual(EVERY_START_IN_ORDER.map((type) => ({ type })));
  });
});

const CALLS_WITH_EVERY_KIND_OF_START = 21;

describe("the process dying at any call, and the next one working under other conditions", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const first = testApplication({ world: worldWhoseFirstRunGivesUp(), policy: EVERY_KIND_OF_START });
    const calls = await callsIn(first, async (app) => {
      await open(app, stream);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_EVERY_KIND_OF_START);
  });

  it.each(everyDeath(CALLS_WITH_EVERY_KIND_OF_START))(
    "at call $atCall, $moment it took effect: each start says the conditions of the process that recorded it",
    async (death) => {
      const parts = {
        store: new MemoryStore(),
        world: worldWhoseFirstRunGivesUp(),
        policy: EVERY_KIND_OF_START,
      };
      const first = testApplication({ ...parts, startConditions: FIRST, ids: sequentialIds("first") });
      const dying = mortal(first, death);
      await open(dying.app, stream);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();
      const survivor = testApplication({ ...parts, startConditions: SECOND, ids: sequentialIds("second") });
      const startedBefore = conditionsSaidByStarts(await historyOf(survivor, stream)).length;
      await runUntilIdle(survivor);

      expect((await statusOf(survivor, stream)).status).toBe("merged");
      expect(conditionsSaidByStarts(await historyOf(survivor, stream))).toEqual(
        EVERY_START_IN_ORDER.map((type, place) => ({ type, ...(place < startedBefore ? FIRST : SECOND) })),
      );
    },
  );
});
