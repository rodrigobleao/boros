import { describe, expect, it } from "vitest";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_STEP,
  CALLS_OF_STARTING_BOROS,
  CALLS_THAT_COMPARE_WITH_PASSED_FILES,
} from "../testing/calls.ts";
import { tellOneJobWaitsBehindRunning } from "../testing/checks.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { first, second } from "../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import {
  ForgeWithJobs,
  type PartsOfShop,
  partsOfShopInOrder,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";
import { sendingsRecordedIn } from "../testing/rounds-recorded.ts";

const LOOKS_UNTIL_BOTH_ARE_IN = 4;
const STREAMS = 2;
const ROUNDS_SENT = 3;
const JOBS_ASKED = 2;
const REBASED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS =
  CALLS_OF_STARTING_BOROS +
  STREAMS * CALLS_OF_A_STEP +
  CALLS_THAT_COMPARE_WITH_PASSED_FILES +
  JOBS_ASKED +
  ROUNDS_SENT * CALLS_OF_A_REMOTE_PASS +
  REBASED +
  CALLS_OF_A_LOCAL_ROUND +
  STREAMS * (CALLS_FROM_THE_TRUNK_ON + TRUNK_READ_AFTER_ENTRY);

class ForgeWhoseFirstRoundLasts extends ForgeWithJobs {
  readonly seen: string[] = [];
  private untilSecondCame = Promise.withResolvers<void>();
  private hasSecondCome = false;

  endWaitsOfDeadBoros(): void {
    this.untilSecondCame.resolve();
    if (!this.hasSecondCome) this.untilSecondCame = Promise.withResolvers<void>();
  }

  override async readJobsOfCommit(...asked: Parameters<ForgeWithJobs["readJobsOfCommit"]>) {
    const jobs = await super.readJobsOfCommit(...asked);
    const isFirstQuestion = this.askedForJobs.length === 1;
    const answer = isFirstQuestion ? tellOneJobWaitsBehindRunning(asked[1]) : jobs;
    this.seen.push(answer.kind);
    return answer;
  }

  override async judge(...asked: Parameters<ForgeWithJobs["judge"]>) {
    this.judged.push(asked[1]);
    const stream = this.streamOf.get(asked[1]);
    this.seen.push(`judges ${stream}`);
    if (stream === second) {
      this.hasSecondCome = true;
      this.untilSecondCame.resolve();
    }
    await this.untilSecondCame.promise;
    return { kind: "passed" } as const;
  }
}

function partsWithLastingRound() {
  const checks = new ForgeWhoseFirstRoundLasts();
  return { ...partsOfShopInOrder({ checks }), checks };
}

async function serveUntilBothAreIn(parts: PartsOfShop, app: TestApplication) {
  const shop = serveShopInOrder(parts, app);
  for (let look = 0; look < LOOKS_UNTIL_BOTH_ARE_IN; look++) await shop.letTimePass(ROUND_LOOK_INTERVAL_MS);
  return shop;
}

async function askForBoth(parts: PartsOfShop): Promise<void> {
  for (const stream of [first, second]) await plan(testApplication(parts), stream, oneStep);
}

describe("the process dying at any call, with one round at the forge and one that waits to be sent", () => {
  it("makes a known number of calls when it lives, and dies at every one", async () => {
    const parts = partsWithLastingRound();
    await askForBoth(parts);
    const made = await callsIn(testApplication(parts), async (living) => {
      const shop = await serveUntilBothAreIn(parts, living);
      await shop.close();
    });
    expect(made).toBe(CALLS);
    expect(parts.checks.seen).toEqual([
      `judges ${first}`,
      "job_waits",
      "no_job_waits",
      `judges ${second}`,
      `judges ${second}`,
    ]);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: both end as in one that lived, and two rounds never leave on one answer",
    async (death) => {
      const parts = partsWithLastingRound();
      const { checks, world } = parts;
      await askForBoth(parts);
      const { offer } = world;
      world.offer = (project, stream, commit) => {
        checks.seen.push(`offers ${stream}`);
        return offer(project, stream, commit);
      };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await Promise.race([serveUntilBothAreIn(parts, dying.app), dying.died]);
      checks.endWaitsOfDeadBoros();
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      const shop = await serveUntilBothAreIn(parts, survivor);
      await shop.close();

      const entered = await Promise.all([first, second].map((stream) => statusOf(survivor, stream)));
      expect(entered.map(({ status }) => status)).toEqual(["merged", "merged"]);
      const [offered, answered, next] = [`offers ${first}`, "no_job_waits", `offers ${second}`].map((what) =>
        checks.seen.indexOf(what),
      );
      expect(offered).toBeGreaterThanOrEqual(0);
      expect(answered).toBeGreaterThan(Number(offered));
      expect(next).toBeGreaterThan(Number(answered));
      for (const [stream, purposes] of [
        [first, ["change"]],
        [second, ["change", "integration"]],
      ] as const) {
        const history = await historyOf(survivor, stream);
        expect(sendingsRecordedIn(history).map(({ purpose }) => purpose)).toEqual(purposes);
        const passed = history.flatMap(({ body }) =>
          body.type === "GatesPassed" && body.remote ? [body.purpose] : [],
        );
        expect(passed).toEqual(purposes);
        expect(history.filter(({ body }) => body.type === "RunStarted")).toHaveLength(1);
      }
    },
  );
});
