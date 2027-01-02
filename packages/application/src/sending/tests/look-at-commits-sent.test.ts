import { EffectIdSchema, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { NO_JOB_WAITS } from "../../testing/checks.ts";
import { first, third } from "../../testing/entry-line.ts";
import {
  cancelThird,
  jobsRun,
  jobsWait,
  lookWithThirdAndFirstSent,
  NOT_LISTED,
  OF_FIRST,
  OF_THIRD,
} from "../../testing/looks-at-jobs.ts";
import { commitSent, recordRoundSent } from "../../testing/rounds-asked.ts";

const NEWER_OF_FIRST = commitSent("c");

const NOTHING_SEEN = { kind: "seen", stuck: [], jobsWaiting: 0, jobsRunning: 0 };

const MINUTES_TO_START_AND_END = 30 + 15;
const CHECKS_WITH_SHORT_TIMES = {
  ...PROJECT_CHECKED_ONCE_WHOLE,
  checks: {
    repository: "acme/shop",
    certain: [],
    everyStep: false,
    reruns: 1,
    startTimeoutMinutes: 30,
    timeoutMinutes: 15,
  },
};

describe("a round that nobody awaits any more", () => {
  it("is asked about until its project gives a check no more time to start and to end, counted from when it was sent", async () => {
    const looking = await lookWithThirdAndFirstSent([CHECKS_WITH_SHORT_TIMES]);
    const { clock, jobs, look, lookLater, takeAskedForJobs } = looking;
    jobs.set(OF_THIRD, jobsWait("lint"));
    clock.advance(10 * MS_PER_MINUTE);
    await cancelThird(looking);
    await lookLater((MINUTES_TO_START_AND_END - 10) * MS_PER_MINUTE - 1);
    expect(takeAskedForJobs()).toEqual([OF_FIRST, OF_THIRD]);
    clock.advance(MS_PER_MINUTE);
    expect(await look()).toEqual(NOTHING_SEEN);
    expect(takeAskedForJobs()).toEqual([OF_FIRST]);
  });

  it("is asked about no more at the very instant that time is over", async () => {
    const looking = await lookWithThirdAndFirstSent([CHECKS_WITH_SHORT_TIMES]);
    await cancelThird(looking);
    await looking.lookLater(MINUTES_TO_START_AND_END * MS_PER_MINUTE);
    expect(looking.takeAskedForJobs()).toEqual([OF_FIRST]);
  });

  it("is asked about again while none of its jobs is listed or one waits, and not once all of them ended", async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { app, jobs, lookLater, takeAskedForJobs } = looking;
    await recordRoundSent(app, first, NEWER_OF_FIRST);
    await cancelThird(looking);
    const asked = [NEWER_OF_FIRST, OF_THIRD, OF_FIRST];
    for (const does of [NOT_LISTED, jobsWait("lint"), NO_JOB_WAITS]) {
      jobs.set(OF_THIRD, does);
      await lookLater();
      expect(takeAskedForJobs()).toEqual(asked);
    }
    jobs.set(OF_THIRD, jobsRun(1));
    expect(await lookLater()).toEqual(NOTHING_SEEN);
    expect(takeAskedForJobs()).toEqual([NEWER_OF_FIRST, OF_FIRST]);
  });

  it("is asked about though all its jobs had ended while it was awaited, since one may have been run again", async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { jobs, lookLater } = looking;
    jobs.set(OF_THIRD, NO_JOB_WAITS);
    await lookLater();
    await lookLater();
    await cancelThird(looking);
    jobs.set(OF_THIRD, jobsRun(1));
    expect(await lookLater()).toEqual({ ...NOTHING_SEEN, jobsRunning: 1 });
  });

  it("is asked about once when the same commit was sent twice", async () => {
    const looking = await lookWithThirdAndFirstSent();
    await recordRoundSent(looking.app, third, OF_THIRD, EffectIdSchema.parse("round-sent-anew"));
    await cancelThird(looking);
    await looking.look();
    expect(looking.takeAskedForJobs()).toEqual([OF_FIRST, OF_THIRD]);
  });
});

describe("the log of a project", () => {
  it("is read from its start once, and then from where it was left, also after a commit whose jobs ended", async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { app, jobs, store, look, lookLater, takeAskedForJobs } = looking;
    const readEnd = () => app.store.transaction((tx) => tx.lastCursor());
    await cancelThird(looking);
    jobs.set(OF_THIRD, NO_JOB_WAITS);
    const firstEnd = await readEnd();
    await look();
    await recordRoundSent(app, first, NEWER_OF_FIRST);
    const secondEnd = await readEnd();
    takeAskedForJobs();
    await lookLater();
    expect(takeAskedForJobs()).toEqual([NEWER_OF_FIRST, OF_FIRST]);
    await lookLater();
    expect(store.logsReadAfter).toEqual([
      { project: "shop", after: 0, limit: firstEnd },
      { project: "shop", after: firstEnd, limit: secondEnd },
      { project: "shop", after: secondEnd, limit: secondEnd },
    ]);
  });
});
