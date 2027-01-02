import { describe, expect, it } from "vitest";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { first, second } from "../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  NEVER_STARTS,
  type PartsWithMachines,
  partsOfShopWithMachines,
  readWhatWasToldStuck,
  type ShopWithMachines,
  serveShopWithMachines,
} from "../testing/forge-with-machines.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import { sendingsRecordedIn } from "../testing/rounds-recorded.ts";

const RERUNS_WHEN_LEFT_OUT = 2;
const MINUTES_AT_MOST = 30;

const ENDINGS = [
  {
    how: "whose new run ends well",
    newRunDoes: "ended",
    calls: 53,
    timesRunAgain: 1,
    told: ["ChecksToldStuck", "StuckChecksWentOn"],
    end: { status: "merged" },
  },
  {
    how: "whose new runs are stuck too",
    newRunDoes: "waits",
    calls: 56,
    timesRunAgain: RERUNS_WHEN_LEFT_OUT,
    told: ["ChecksToldStuck"],
    end: { status: "parked", reason: "effect_failed" },
  },
] as const;

async function partsWithFirstStuck(newRunDoes: "waits" | "ended"): Promise<PartsWithMachines> {
  const parts = partsOfShopWithMachines();
  parts.checks.jobsOfNextCommit.set(first, NEVER_STARTS);
  parts.checks.newRunDoes = newRunDoes;
  for (const stream of [first, second]) await plan(testApplication(parts), stream, oneStep);
  return parts;
}

async function areBothOver(parts: PartsWithMachines): Promise<boolean> {
  const app = testApplication(parts);
  const states = await Promise.all([first, second].map((stream) => statusOf(app, stream)));
  return states.every(({ status }) => status === "merged" || status === "parked");
}

async function serveUntilBothAreOver(
  parts: PartsWithMachines,
  app: TestApplication,
  hasDied = () => false,
): Promise<ShopWithMachines> {
  const shop = serveShopWithMachines(parts, app);
  await shop.lookAgain();
  for (let minute = 0; minute < MINUTES_AT_MOST && !hasDied() && !(await areBothOver(parts)); minute++)
    await shop.letMinutesPass(1);
  return shop;
}

describe.each(ENDINGS)("the process dying at any call, with a stuck job $how", (ending) => {
  const { newRunDoes, calls, timesRunAgain, told, end } = ending;

  const expectEndOfBoth = async (parts: PartsWithMachines, app: TestApplication) => {
    expect((await readWhatWasToldStuck(app, first)).map(({ type }) => type)).toEqual(told);
    expect(await readWhatWasToldStuck(app, second)).toEqual([]);
    expect(parts.checks.ranAgain).toHaveLength(timesRunAgain);
    expect(await statusOf(app, first)).toMatchObject(end);
    expect((await statusOf(app, second)).status).toBe("merged");
    const history = await historyOf(app, first);
    const sent = sendingsRecordedIn(history).map(({ purpose }) => purpose);
    expect(sent).toEqual([...new Set(sent)]);
    expect(history.filter(({ body }) => body.type === "RunStarted")).toHaveLength(1);
  };

  it("makes a known number of calls when it lives, and dies at every one", async () => {
    const parts = await partsWithFirstStuck(newRunDoes);
    const made = await callsIn(testApplication(parts), async (living) => {
      await (await serveUntilBothAreOver(parts, living)).close();
    });
    await expectEndOfBoth(parts, testApplication(parts));
    expect(made).toBe(calls);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: it is told stuck once, run again no more than in one that lived, and the other round is sent",
    async (death) => {
      const parts = await partsWithFirstStuck(newRunDoes);
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      let isDead = false;
      void dying.died.then(() => {
        isDead = true;
      });
      await Promise.race([serveUntilBothAreOver(parts, dying.app, () => isDead), dying.died]);
      parts.checks.endQuestionsOfDeadBoros();
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await (await serveUntilBothAreOver(parts, survivor)).close();
      await expectEndOfBoth(parts, survivor);
    },
  );
});
