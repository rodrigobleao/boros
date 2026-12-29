import { MS_PER_MINUTE } from "@boros/kernel";
import { beforeAll, describe, expect, it } from "vitest";
import { TRUNK_LOOK_INTERVAL_MS } from "../gates/wait-for-trunk.ts";
import { runUntilIdle } from "../service/run.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  askForWork,
  BUILD,
  books,
  breakTrunk,
  countRefusals,
  maps,
  shopWhoseTrunkBreaks,
  trunksAsked,
} from "../testing/red-trunk.ts";
import { statusOf } from "../testing/requests.ts";

const ENDS_OF_THE_FAULT = [
  { how: "a trunk that moved", asked: 2 },
  { how: "a check that passes on it again", asked: 3 },
] as const;

function shopThatIsMended(how: (typeof ENDS_OF_THE_FAULT)[number]["how"]) {
  const parts = shopWhoseTrunkBreaks();
  const { world, checks, clock, policy } = parts;
  const { onChecks } = checks;
  let isGone = false;
  checks.onChecks = (commit) => (isGone ? { kind: "passed" } : onChecks(commit));
  const pace = policy.revisit.afterMinutes * MS_PER_MINUTE;
  const work = async (app: TestApplication) => {
    breakTrunk(world);
    await askForWork(app, books, maps);
    clock.advance(pace);
    await runUntilIdle(app);
    if (how === "a trunk that moved") {
      if (!isGone) world.memory.repository.land(BUILD, "works again\n");
      isGone = true;
      clock.advance(TRUNK_LOOK_INTERVAL_MS);
    } else {
      isGone = true;
      clock.advance(pace);
    }
    await runUntilIdle(app);
  };
  return { parts, work };
}

const endOf = async (app: TestApplication) => ({
  statuses: [(await statusOf(app, books)).status, (await statusOf(app, maps)).status],
  refusals: await countRefusals(app, books, maps),
});

describe.each(ENDS_OF_THE_FAULT)(
  "the process dying while streams wait for a red trunk that ends by $how",
  ({ how, asked }) => {
    let calls = 0;
    beforeAll(async () => {
      const { parts, work } = shopThatIsMended(how);
      const app = testApplication(parts);
      calls = await callsIn(app, work);
      expect(await endOf(app)).toEqual({ statuses: ["merged", "merged"], refusals: [1, 0] });
      expect(trunksAsked(app)).toBe(asked);
    });

    it("costs no stream an attempt more, before and after every call", async () => {
      for (const death of everyDeath(calls)) {
        const { parts, work } = shopThatIsMended(how);
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await Promise.race([work(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        await work(survivor);
        const at = `at call ${death.atCall}, ${death.moment} it took effect`;
        expect(await endOf(survivor), at).toEqual({ statuses: ["merged", "merged"], refusals: [1, 0] });
      }
    });
  },
);

describe("the process dying while the trunk is asked about for the first time", () => {
  const work = async (app: TestApplication) => {
    breakTrunk(app.world);
    await askForWork(app, books, maps);
  };

  it("has the forge asked about one commit alone, whoever asks again, and the second stream spends nothing", async () => {
    const calls = await callsIn(testApplication(shopWhoseTrunkBreaks()), work);
    for (const death of everyDeath(calls)) {
      const parts = shopWhoseTrunkBreaks();
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([work(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await work(survivor);
      const at = `at call ${death.atCall}, ${death.moment} it took effect`;
      expect(trunksAsked(survivor), at).toBe(1);
      expect(await countRefusals(survivor, books, maps), at).toEqual([1, 0]);
    }
  });
});
