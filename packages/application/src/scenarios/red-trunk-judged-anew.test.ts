import { type CommitId, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { askTrunk } from "../gates/ask-trunk.ts";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { START_OF_LOG } from "../log/cursor.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { dispatch } from "../service/dispatch.ts";
import { runUntilIdle } from "../service/run.ts";
import { directoryOf, type FakeWorld, testApplication } from "../testing/fakes.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  countRunsOf,
  maps,
  mending,
  openShop,
  policyWith,
  prices,
  refusalBy,
  refusalsOf,
  shopWhoseTrunkBreaks,
  trunksAsked,
  workAfter,
} from "../testing/red-trunk.ts";
import { historyOf, statusOf } from "../testing/requests.ts";
import { planInProject } from "../testing/stopped-queues.ts";
import { StoreCountingReadingsOfProjectLog } from "../testing/store-counting-readings.ts";

const ONE_ATTEMPT = { maxAttemptsPerStep: 1, replan: { times: 0 } };
const ANSWERS_ON_TRUNK = ["verify", undefined, "static", undefined];

function findRefusingCheck(
  { memory, trunkOffers }: FakeWorld,
  commit: CommitId,
  answersToMaps: string[],
): string | undefined {
  const asked = [...new Set(trunkOffers.commits)];
  if (asked.includes(commit)) return ANSWERS_ON_TRUNK[asked.indexOf(commit)];
  const files = memory.repository.filesOf(commit);
  if (files.has(`src/${maps}.ts`)) return answersToMaps.shift();
  return files.has(`src/${books}.ts`) ? "verify" : "static";
}

describe("a stream that waits for one check and then for another, at a forge that repeats its first answer about a commit", () => {
  it.each([
    { how: "in one round", rerunsOnFailure: 0, answersToMaps: ["verify", "static"] },
    {
      how: "in a round and in the one that asks again after another refusal",
      rerunsOnFailure: 1,
      answersToMaps: ["verify", "lint", "static"],
    },
  ])("has a commit judged that nobody judged after each wait, $how", async (told) => {
    const policy = policyWith({ ...ONE_ATTEMPT, gates: { rerunsOnFailure: told.rerunsOnFailure } });
    const shop = openShop(shopWhoseTrunkBreaks({ policy }));
    const { app, checks, world } = shop;
    const answersToMaps = [...told.answersToMaps];
    checks.onChecks = (commit) => {
      const gate = findRefusingCheck(world, commit, answersToMaps);
      return gate === undefined ? { kind: "passed" } : refusalBy(gate);
    };
    const pace = policy.revisit.afterMinutes * MS_PER_MINUTE;
    await askForWork(app, books);
    await askForWork(app, maps);
    await askForWork(app, mending);
    expect(trunksAsked(app)).toBe(1);

    await workAfter(shop, pace);
    expect(trunksAsked(app)).toBe(3);
    expect((await statusOf(app, maps)).status).toBe("checking");

    await workAfter(shop, pace);
    expect((await statusOf(app, maps)).status).toBe("merged");
    expect((await refusalsOf(app, maps)).filter(({ type }) => type === "GatesFailed")).toEqual([]);
    expect(countRunsOf(app, maps)).toBe(1);
  });
});

describe("a stream that was asked for before the trunk was found red", () => {
  it("waits also when it was at work after that instant", async () => {
    const { app, world, clock } = openShop();
    breakTrunk(world);
    const { onRun } = world;
    world.onRun = (request) => {
      if (request.workspace.stream === books && request.attempt > 1) clock.advance(1);
      return onRun(request);
    };
    await askForWork(app, books, maps);
    expect(countRunsOf(app, books)).toBe(2);
    expect(await countRefusals(app, books, maps)).toEqual([1, 0]);
  });
});

describe("the next look at a stream that waits for a red trunk", () => {
  const lookOnce = async (end: (world: FakeWorld) => void, ms: number) => {
    const { app, world, clock, project } = openShop();
    breakTrunk(world);
    await askForWork(app, books, maps);
    end(world);
    clock.advance(ms);
    const origin = { organization: project.organization, project: project.id };
    const read = () =>
      app.store.transaction(async (tx) => ({
        pending: await tx.pendingEffects(),
        checks: await tx.checksOnTrunkOf(origin),
      }));
    const [first, other] = (await read()).pending;
    if (first === undefined || other === undefined) throw new Error("The two streams do not wait.");
    await dispatch(app, first);
    const looked = (await read()).pending.find(({ id }) => id === first.id);
    return { app, project, read, looked, first, other, now: clock.now() };
  };
  const mendTrunk = ({ memory }: FakeWorld) => memory.repository.land(BUILD, "works again\n");

  it("comes at once after the forge was asked about the trunk again", async () => {
    const pace = policyWith().revisit.afterMinutes * MS_PER_MINUTE;
    const { looked, now } = await lookOnce(() => {}, pace);
    expect(looked?.retryAt).toBe(now);
  });

  it("is none once the trunk moved: it is due as one that was never begun, and the other still waits", async () => {
    const { looked, first, other, read } = await lookOnce(mendTrunk, TRUNK_LOOK_INTERVAL_MS);
    expect(looked).toMatchObject({ id: first.id });
    expect(looked).not.toHaveProperty("retryAt");
    expect((await read()).checks).toMatchObject([{ waiting: [other.id], returned: [first.id] }]);
  });

  it("leaves who waits and who came back as they are when the check answers about that trunk once more", async () => {
    const { app, project, read, first, other } = await lookOnce(mendTrunk, TRUNK_LOOK_INTERVAL_MS);
    const [red] = (await read()).checks;
    if (red?.kind !== "red") throw new Error("The trunk is not red.");
    await askTrunk(app, project, red, red);
    expect((await read()).checks).toMatchObject([
      { timesAsked: 2, waiting: [other.id], returned: [first.id] },
    ]);
  });
});

describe("the commit that the forge is asked about", () => {
  it("is the one that the last step sealed for a stream that never waited, though a check passes on the trunk by itself", async () => {
    const shop = openShop();
    const { app, checks, world } = shop;
    checks.onChecks = (commit) =>
      world.trunkOffers.commits.includes(commit) ? { kind: "passed" } : refusalBy("verify");
    await askForWork(app, books, maps);
    expect(trunksAsked(app)).toBe(1);
    checks.onChecks = () => ({ kind: "passed" });
    const judgedBefore = checks.judged.length;
    await askForWork(app, prices);
    const sealed = (await historyOf(app, prices)).flatMap(({ body }) =>
      body.type === "StepSealed" ? [body.commit] : [],
    );
    expect(sealed).toHaveLength(1);
    expect(checks.judged.slice(judgedBefore)).toEqual(sealed);
  });

  it("is the one it refused before when the trunk moved and the change clashes with it, so that refusal counts at once", async () => {
    const shop = openShop();
    const { app, checks, world } = shop;
    breakTrunk(world);
    await askForWork(app, books, maps);
    const isOfMaps = (commit: CommitId) => world.memory.repository.filesOf(commit).has(`src/${maps}.ts`);
    const judgedOfMaps = () => checks.judged.filter(isOfMaps);
    const [refused, ...others] = judgedOfMaps();
    expect(others).toEqual([]);
    world.memory.repository.land(`src/${maps}.ts`, "from elsewhere\n");
    await workAfter(shop, TRUNK_LOOK_INTERVAL_MS);
    expect(await countRefusals(app, maps)).toEqual([1]);
    expect(judgedOfMaps().filter((commit) => commit === refused)).toHaveLength(2);
  });
});

describe("the question whether the trunk is red", () => {
  it("is asked for each project by itself when two are in one repository", async () => {
    const parts = shopWhoseTrunkBreaks();
    const blog = ProjectConfigSchema.parse({ ...parts.project, id: "blog" });
    const app = { ...testApplication(parts), projects: directoryOf(parts.project, blog) };
    breakTrunk(parts.world);
    await askForWork(app, books, maps);
    expect(trunksAsked(app)).toBe(1);
    for (const stream of [prices, StreamIdSchema.parse("authors")]) await planInProject(app, blog, stream);
    await runUntilIdle(app);
    expect(trunksAsked(app)).toBe(2);
  });

  it("comes from the log of the project, read from its start to its end", async () => {
    const store = new StoreCountingReadingsOfProjectLog();
    const { app, world } = openShop({
      ...shopWhoseTrunkBreaks({ policy: policyWith(ONE_ATTEMPT) }),
      store,
    });
    breakTrunk(world);
    await askForWork(app, books);
    const eventsBefore = (await historyOf(app, books)).length;
    store.readings.splice(0);
    await askForWork(app, maps);
    const [reading, ...rest] = store.readings;
    expect(reading?.after).toBe(START_OF_LOG);
    expect(reading?.limit).toBeGreaterThan(eventsBefore);
    expect(rest).toEqual([]);
  });
});
