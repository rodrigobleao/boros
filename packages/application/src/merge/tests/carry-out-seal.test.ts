import {
  MAX_CHANGED_PATH_CHARS,
  MAX_NAMED_OUTSIDE_PATHS,
  type Plan,
  PlanSchema,
  PolicySchema,
  type StreamEvent,
  type StreamId,
} from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import type { SealLabel } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, oneStep, open, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";

const policy = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });

const [model, endpoint] = twoSteps;
const API_ONLY = ["packages/api/**"];
const apiStep = PlanSchema.parse([{ ...endpoint, paths: API_ONLY }]);

const OUTSIDE_API = "packages/kernel/src/x.ts";
const CHANGED = ["packages/api/src/books.ts", OUTSIDE_API, "docs/notes.md", "docs/map.svg", "README.md"];
const SHOWN_OUTSIDE = `2. Add the endpoint\nExpose the books.\nPaths that this step changed and its plan did not expect:\n- ${OUTSIDE_API}\n\n`;

function worldWhereEachStepWrites(...pathsOfSteps: (readonly string[])[]): FakeWorld {
  const world = new FakeWorld();
  world.onRun = ({ workspace, step, attempt }) => {
    world.memory.remove(workspace.path, `src/${workspace.stream}.ts`);
    for (const path of pathsOfSteps[step] ?? []) {
      world.memory.write(workspace.path, path, `written by the attempt ${attempt} of step ${step}\n`);
    }
    return { kind: "succeeded", summary: "done" };
  };
  return world;
}

type StepSealed = Extract<StreamEvent, { type: "StepSealed" }>;

async function sealedEvents(app: TestApplication): Promise<StepSealed[]> {
  const events = (await historyOf(app, stream)).map((event) => event.body);
  return events.flatMap((event) => (event.type === "StepSealed" ? [event] : []));
}

async function sealWork(world: FakeWorld, steps: Plan) {
  const app = testApplication({ world, policy });
  await plan(app, stream, steps);
  await runUntilIdle(app);
  return { app, sealed: await sealedEvents(app) };
}

const reviewBriefsIn = (world: FakeWorld) =>
  world.requests.filter(({ purpose }) => purpose === "review").map(({ brief }) => brief.opening);

describe("the seal of a step that names the paths it expects to change", () => {
  it("counts and names the ones outside them, never a document, and the reviewer reads them under that step", async () => {
    const world = worldWhereEachStepWrites(["packages/kernel/src/model.ts"], CHANGED);
    const { app, sealed } = await sealWork(world, PlanSchema.parse([model, ...apiStep]));

    expect(sealed.map(({ outside }) => outside)).toEqual([undefined, { count: 1, paths: [OUTSIDE_API] }]);
    const [brief] = reviewBriefsIn(world);
    expect(brief).toContain(`1. Add the model\nCreate the book model.\n\n${SHOWN_OUTSIDE}`);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("reports a count of zero when nothing is outside, and the reviewer is told of no path", async () => {
    const world = worldWhereEachStepWrites(["packages/api/src/books.ts", "docs/notes.md"]);
    const { sealed } = await sealWork(world, apiStep);

    expect(sealed.map(({ outside }) => outside)).toEqual([{ count: 0, paths: [] }]);
    expect(reviewBriefsIn(world)).toHaveLength(1);
    expect(reviewBriefsIn(world)[0]).not.toContain("did not expect");
  });

  it("goes by the tiers of the policy for what is never counted", async () => {
    const world = worldWhereEachStepWrites(["notes/today.log", "docs/notes.md"]);
    const rules = [{ tier: "T0", paths: ["notes/**"] }];
    const app = testApplication({ world, policy: PolicySchema.parse({ ...policy, risk: { rules } }) });
    await plan(app, stream, apiStep);
    await runUntilIdle(app);

    expect((await sealedEvents(app)).map(({ outside }) => outside)).toEqual([
      { count: 1, paths: ["docs/notes.md"] },
    ]);
  });

  it("names the first that fit and counts them all, and a path too long to be named is counted and never cut", async () => {
    const longest = filled("src/a", MAX_CHANGED_PATH_CHARS);
    const tooLong = filled("src/b", MAX_CHANGED_PATH_CHARS + 1);
    const others = Array.from({ length: MAX_NAMED_OUTSIDE_PATHS }, (_, index) => `src/c${index + 100}.ts`);
    const { sealed } = await sealWork(worldWhereEachStepWrites([longest, tooLong, ...others]), apiStep);

    expect(sealed.map(({ outside }) => outside)).toEqual([
      { count: MAX_NAMED_OUTSIDE_PATHS + 2, paths: [longest, ...others.slice(0, -1)] },
    ]);
  });

  it("refuses nothing: the same work goes the same way, and its change has the same tier, as with no list", async () => {
    const eventsOf = async (steps: Plan) => {
      const { app } = await sealWork(worldWhereEachStepWrites(CHANGED), steps);
      const bodies = (await historyOf(app, stream)).slice(1).map(({ body }) => body);
      return bodies.map((body) => (body.type === "StepSealed" ? { ...body, outside: undefined } : body));
    };
    expect(await eventsOf(apiStep)).toEqual(await eventsOf(PlanSchema.parse([endpoint])));
  });
});

describe("the seal of a repair that changed nothing", () => {
  it("still tells the paths outside the step that its first commit wrote, and the next review reads them again", async () => {
    const world = worldWhereEachStepWrites(CHANGED);
    world.onReview = () =>
      reviewBriefsIn(world).length === 1
        ? { verdict: "reject", findings: [{ path: OUTSIDE_API, problem: "A rule.", evidence: "AGENTS.md" }] }
        : { verdict: "approve", findings: [] };
    const { app, sealed } = await sealWork(world, apiStep);

    const [first, repaired] = sealed;
    expect(sealed).toHaveLength(2);
    expect(repaired).toEqual(first);
    expect(repaired?.outside).toEqual({ count: 1, paths: [OUTSIDE_API] });
    const briefs = reviewBriefsIn(world);
    expect(briefs).toHaveLength(2);
    for (const brief of briefs) expect(brief).toContain(SHOWN_OUTSIDE.replace("2. ", "1. "));
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("the seal of the one commit that holds every step, once the work was put on a newer trunk", () => {
  const OF_FIRST = "packages/kernel/src/first.ts";
  const OF_SECOND = "packages/kernel/src/second.ts";
  const bothName = PlanSchema.parse([{ ...model, paths: ["packages/cli/**"] }, ...apiStep]);
  const pathsUnder = (step: string, paths: readonly string[]) =>
    `${step}\nPaths that this step changed and its plan did not expect:\n${paths.map((path) => `- ${path}\n`).join("")}\n`;

  async function sealAfterReview(needsCurrentTrunk: boolean) {
    const world = worldWhereEachStepWrites([OF_FIRST], [OF_FIRST, OF_SECOND]);
    const finding = { path: OF_SECOND, problem: "A rule.", evidence: "AGENTS.md" };
    world.onReview = () => {
      if (reviewBriefsIn(world).length > 1) return { verdict: "approve", findings: [] };
      world.memory.repository.land("docs/entered.md", "from elsewhere\n");
      return {
        verdict: "reject",
        findings: [{ ...finding, ...(needsCurrentTrunk ? { needsCurrentTrunk: true } : {}) }],
      };
    };
    const { sealed } = await sealWork(world, bothName);
    expect(sealed).toHaveLength(3);
    return { outside: sealed.at(-1)?.outside, brief: reviewBriefsIn(world).at(-1) };
  }

  it("tells under the last step no path that an earlier one is told to have changed, and the reviewer reads each once", async () => {
    const { outside, brief } = await sealAfterReview(true);

    expect(outside).toEqual({ count: 1, paths: [OF_SECOND] });
    expect(brief).toContain(pathsUnder("Create the book model.", [OF_FIRST]));
    expect(brief).toContain(pathsUnder("Expose the books.", [OF_SECOND]));
  });

  it("tells every path of the last step while each step has a commit of its own", async () => {
    const { outside } = await sealAfterReview(false);

    expect(outside).toEqual({ count: 2, paths: [OF_FIRST, OF_SECOND] });
  });
});

describe("the seal of a step that names no paths", () => {
  it("does not ask the workspace for them, and is reported with the commit alone", async () => {
    const world = worldWhereEachStepWrites(CHANGED, CHANGED);
    const asked: number[] = [];
    world.pathsChangedBySeal = async (_project, _stream, ask) => {
      asked.push(ask);
      return CHANGED;
    };
    const { sealed } = await sealWork(world, twoSteps);

    expect(asked).toEqual([]);
    expect(sealed.map((event) => Object.keys(event).sort())).toEqual([
      ["commit", "step", "type"],
      ["commit", "step", "type"],
    ]);
    expect(reviewBriefsIn(world)[0]).not.toContain("did not expect");
  });
});

function labelsGivenTo(world: FakeWorld): SealLabel[] {
  const labels: SealLabel[] = [];
  const { seal } = world;
  world.seal = (project, id, label) => {
    labels.push(label);
    return seal.call(world, project, id, label);
  };
  return labels;
}

describe("the label that the workspace is given with a seal", () => {
  it("says the ask, the step, the attempt that passed, the title of the step and who did the work", async () => {
    const world = new FakeWorld();
    world.onRun = ({ step, attempt }) =>
      step === 0 && attempt === 1
        ? { kind: "failed", why: "the agent gave up" }
        : { kind: "succeeded", summary: "done" };
    const labels = labelsGivenTo(world);
    await sealWork(world, twoSteps);

    expect(labels).toEqual([
      {
        ask: 4,
        step: 0,
        attempt: 2,
        title: "Add the model",
        madeBy: "fake",
        issueReferencesAskedByIntent: [],
      },
      {
        ask: 7,
        step: 1,
        attempt: 1,
        title: "Add the endpoint",
        madeBy: "fake",
        issueReferencesAskedByIntent: [],
      },
    ]);
  });

  it.each([
    ["boros planned", open],
    [
      "came with its steps",
      (app: TestApplication, id: StreamId, intent: string) => plan(app, id, oneStep, `plan-${id}`, intent),
    ],
  ])("carries only the lines of the intent that close no issue, for a request that %s", async (_how, ask) => {
    const world = new FakeWorld();
    const labels = labelsGivenTo(world);
    const app = testApplication({ world, policy });
    await ask(app, stream, "Sell books. Refs #2298. Keep the prices, and Closes #7.");
    await runUntilIdle(app);

    expect(labels.map(({ issueReferencesAskedByIntent }) => issueReferencesAskedByIntent)).toEqual([
      ["Refs #2298"],
    ]);
  });
});

const CALLS_WITH_A_LIST_AND_A_REVIEW = 13;

describe("the process dying while a step that names its paths is sealed and reviewed", () => {
  it("dies at every call that the work makes, and asking for the changed paths comes right after the seal", async () => {
    const world = worldWhereEachStepWrites(CHANGED);
    const order: string[] = [];
    const { seal, pathsChangedBySeal } = world;
    world.seal = (...given) => {
      order.push("seal");
      return seal.apply(world, given);
    };
    world.pathsChangedBySeal = (...given) => {
      order.push("paths");
      return pathsChangedBySeal(...given);
    };
    const calls = await callsIn(testApplication({ world, policy }), async (app) => {
      await plan(app, stream, apiStep);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_LIST_AND_A_REVIEW);
    expect(order).toEqual(["seal", "paths"]);
  });

  it.each(everyDeath(CALLS_WITH_A_LIST_AND_A_REVIEW))(
    "at call $atCall, $moment it took effect: a new process seals once, with the same count and the same path",
    async (death) => {
      const store = new MemoryStore();
      const world = worldWhereEachStepWrites(CHANGED);
      const dying = mortal(testApplication({ store, world, policy, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, apiStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, policy, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      const neverReadWithoutChecks = { kind: "asked", reading: 1 };
      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: neverReadWithoutChecks,
      });
      expect(await sealedEvents(survivor)).toEqual([
        { type: "StepSealed", step: 0, commit: world.trunk, outside: { count: 1, paths: [OUTSIDE_API] } },
      ]);
      expect(world.log.filter((line) => line.startsWith("commit"))).toHaveLength(1);
      expect(reviewBriefsIn(world)[0]).toContain(SHOWN_OUTSIDE.replace("2. ", "1. "));
    },
  );
});
