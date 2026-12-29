import { MS_PER_MINUTE, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { PROJECT_CHECKED_AFTER_EVERY_STEP } from "../testing/checked-projects.ts";
import { DONE } from "../testing/endings.ts";
import { type FakeWorld, testApplication } from "../testing/fakes.ts";
import {
  askForWork,
  books,
  countRefusals,
  maps,
  openShop,
  policyWith,
  prices,
  refusalBy,
  shopWhoseTrunkBreaks,
  trunksAsked,
} from "../testing/red-trunk.ts";
import { plan, statusOf, twoSteps } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const ONE_TRY = policyWith({ maxAttemptsPerStep: 1, replan: { times: 0 } });

function shopThatRefuses(gates: Readonly<Partial<Record<StreamId, string>>>, trunkRefusedBy?: string) {
  const parts = shopWhoseTrunkBreaks({ policy: ONE_TRY });
  const { world, checks } = parts;
  checks.onChecks = (commit) => {
    if (world.trunkOffers.commits.includes(commit))
      return trunkRefusedBy === undefined ? { kind: "passed" } : refusalBy(trunkRefusedBy);
    const files = world.memory.repository.filesOf(commit);
    const refusing = Object.entries(gates).find(([stream]) => files.has(`src/${stream}.ts`))?.[1];
    return refusing === undefined ? { kind: "passed" } : refusalBy(refusing);
  };
  return parts;
}

const landSomething = (world: FakeWorld, about: string) =>
  world.memory.repository.land(`notes-of-${about}.txt`, "from elsewhere\n");

describe("two streams refused one after the other, for which the trunk is not asked", () => {
  it.each([
    { by: "different checks", gates: { [books]: "verify", [maps]: "static" } },
    {
      by: "a check whose refusal the project calls certain",
      gates: { [books]: "mutation", [maps]: "mutation" },
    },
    {
      by: "a shard of a check whose refusal the project calls certain",
      gates: { [books]: "mutation shard 3", [maps]: "mutation shard 3" },
    },
  ])("are refused by $by, and both refusals count", async ({ gates }) => {
    const { app } = openShop(shopThatRefuses(gates, "verify"));
    await askForWork(app, books, maps);
    expect(await countRefusals(app, books, maps)).toEqual([1, 1]);
    expect(trunksAsked(app)).toBe(0);
  });

  it("are refused on different commits of the trunk, and both refusals count", async () => {
    const { app, world } = openShop(shopThatRefuses({ [books]: "verify", [maps]: "verify" }, "verify"));
    await askForWork(app, books);
    landSomething(world, "the shop");
    await askForWork(app, maps);
    expect(await countRefusals(app, books, maps)).toEqual([1, 1]);
    expect(trunksAsked(app)).toBe(0);
  });

  it("have a pass of the checks on the same trunk between them, and both refusals count", async () => {
    const parts = shopThatRefuses({ [books]: "verify", [maps]: "verify" }, "verify");
    const app = testApplication({ ...parts, project: PROJECT_CHECKED_AFTER_EVERY_STEP });
    parts.world.onRun = ({ step, workspace }) =>
      workspace.stream === prices && step === 1 ? { kind: "failed", why: "It does not build." } : DONE;
    await askForWork(app, books);
    await plan(app, prices, twoSteps);
    await runUntilIdle(app);
    expect((await statusOf(app, prices)).status).toBe("parked");
    await askForWork(app, maps);
    expect(await countRefusals(app, books, prices, maps)).toEqual([1, 0, 1]);
    expect(trunksAsked(app)).toBe(0);
  });
});

describe("a trunk that does not refuse what refused two streams", () => {
  it("is asked once, and every refusal by that check on it counts, also of a third stream", async () => {
    const all = { [books]: "verify", [maps]: "verify", [prices]: "verify" };
    const { app } = openShop(shopThatRefuses(all));
    await askForWork(app, books, maps, prices);
    expect(await countRefusals(app, books, maps, prices)).toEqual([1, 1, 1]);
    expect(trunksAsked(app)).toBe(1);
    expect(app.world.trunkOffers.commits).toHaveLength(1);
  });

  it("makes no refusal wait and tells no trouble when another check refuses it, since nothing was said of the one that refused them", async () => {
    const troubles = new RecordedTroubles();
    const parts = shopThatRefuses({ [books]: "verify", [maps]: "verify" }, "static");
    const app = testApplication({ ...parts, troubles });
    await askForWork(app, books, maps);
    expect(await countRefusals(app, books, maps)).toEqual([1, 1]);
    expect(trunksAsked(app)).toBe(1);
    expect(troubles.told.filter(({ wrong }) => wrong.length > 0)).toEqual([]);
  });
});

describe("a trunk that the forge does not judge", () => {
  it("lets the refusals count, is told as a trouble, and is asked again at the next refusal of another stream", async () => {
    const all = { [books]: "verify", [maps]: "verify", [prices]: "verify" };
    const parts = shopThatRefuses(all, "verify");
    const { world, checks } = parts;
    const troubles = new RecordedTroubles();
    const app = testApplication({ ...parts, troubles });
    let isAway = true;
    checks.beforeAnswer = (commit) => {
      if (isAway && world.trunkOffers.commits.includes(commit))
        throw new Error("no check was started for it.");
    };
    await askForWork(app, books, maps);
    expect(await countRefusals(app, books, maps)).toEqual([1, 1]);
    const about = "the check verify on the trunk of the project shop";
    expect(troubles.lastToldOf(about)).toEqual([
      `Whether ${about} refuses the commit ${world.trunk} by itself could not be told, so what was known of it stands: no check was started for it.`,
    ]);
    expect(troubles.kindOfEachSubject.get(about)).toBe("ended");

    isAway = false;
    await askForWork(app, prices);
    expect(await countRefusals(app, prices)).toEqual([0]);
    expect((await statusOf(app, prices)).status).toBe("checking");
    expect(world.trunkOffers.commits).toHaveLength(2);
    expect(trunksAsked(app)).toBe(1);
    expect(troubles.lastToldOf(about)).toEqual([]);
  });

  it("stays red when it was, and is asked again with a new commit at the pace of the revisits", async () => {
    const parts = shopThatRefuses({ [books]: "verify", [maps]: "verify" }, "verify");
    const { world, checks, clock, policy } = parts;
    const app = testApplication(parts);
    await askForWork(app, books, maps);
    checks.beforeAnswer = () => {
      throw new Error("The forge is away.");
    };
    for (const asked of [2, 3]) {
      clock.advance(policy.revisit.afterMinutes * MS_PER_MINUTE);
      await runUntilIdle(app);
      await runUntilIdle(app);
      expect(world.trunkOffers.commits).toHaveLength(asked);
      expect(trunksAsked(app)).toBe(asked);
    }
    expect(await countRefusals(app, maps)).toEqual([0]);
    expect((await statusOf(app, maps)).status).toBe("checking");
  });
});
