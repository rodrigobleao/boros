import { MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { NO_JOB_WAITS } from "../../testing/checks.ts";
import {
  ABOUT_JOBS_ASKED,
  jobsRun,
  jobsWait,
  lookWithNoRoundSent,
  lookWithThirdAndFirstSent,
  NOT_LISTED,
  OF_FIRST,
  OF_THIRD,
  OF_TRUNK,
} from "../../testing/looks-at-jobs.ts";
import { JOBS_LOOK_INTERVAL_MS } from "../look-at-jobs-asked.ts";

const FORGE_COULD_NOT_SAY = { kind: "forge_could_not_say" };

const seen = (stuck: readonly string[], jobsWaiting: number, jobsRunning = 0) => ({
  kind: "seen",
  stuck,
  jobsWaiting,
  jobsRunning,
});

describe("a look at the jobs that boros asked of the forge", () => {
  it("tells every job that waited stuck at the third look in a row with none running, with how many waited and ran", async () => {
    const { jobs, look, lookLater } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsWait("unit", "lint")).set(OF_FIRST, jobsWait("static"));
    expect(await look()).toEqual(seen([], 3));
    expect(await lookLater()).toEqual(seen([], 3));
    expect(await lookLater()).toEqual(seen(["unit", "lint", "static"], 3));

    jobs.set(OF_THIRD, NO_JOB_WAITS);
    expect(await lookLater()).toEqual(seen(["static"], 1));
  });

  it("tells nothing stuck in hours of looks behind one running job, and says how many run", async () => {
    const { jobs, lookLater } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsWait("unit")).set(OF_FIRST, jobsRun(2));
    for (let minute = 0; minute < (300 * MS_PER_MINUTE) / JOBS_LOOK_INTERVAL_MS; minute++)
      expect(await lookLater()).toEqual(seen([], 1, 2));

    jobs.set(OF_FIRST, NO_JOB_WAITS);
    expect(await lookLater()).toEqual(seen([], 1));
    expect(await lookLater()).toEqual(seen([], 1));
    expect(await lookLater()).toEqual(seen(["unit"], 1));
  });

  it("asks about the awaited commits, each once, ends at the first job that runs, and reads the log of the project only when none runs", async () => {
    const { jobs, store, lookLater, takeAskedForJobs } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsRun(1)).set(OF_FIRST, jobsWait("static"));
    expect(await lookLater()).toEqual(seen([], 0, 1));
    expect(takeAskedForJobs()).toEqual([OF_THIRD]);

    jobs.set(OF_THIRD, NOT_LISTED).set(OF_FIRST, jobsRun(1));
    await lookLater();
    expect(takeAskedForJobs()).toEqual([OF_THIRD, OF_FIRST]);
    expect(store.logsReadAfter).toEqual([]);

    jobs.set(OF_THIRD, jobsWait("unit")).set(OF_FIRST, NOT_LISTED);
    expect(await lookLater()).toEqual(seen([], 1));
    expect(takeAskedForJobs()).toEqual([OF_THIRD, OF_FIRST]);
    expect(store.logsReadAfter).toHaveLength(1);
  });

  it("counts anew in a boros that starts again", async () => {
    const { jobs, checks, clock, startAnew, look, lookLater } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsWait("unit"));
    await look();
    await lookLater();
    const next = startAnew();
    const lookOfNext = () => {
      clock.advance(JOBS_LOOK_INTERVAL_MS);
      return next.tellStuckJobsNow(checks);
    };
    expect(await lookOfNext()).toEqual(seen([], 1));
    expect(await lookOfNext()).toEqual(seen([], 1));
    expect(await lookOfNext()).toEqual(seen(["unit"], 1));
  });
});

describe("the time of a look at the jobs", () => {
  it("is taken one minute after the last one ended, and not a moment before", async () => {
    const { clock, jobs, checks, look, lookLater } = await lookWithThirdAndFirstSent();
    checks.onJobs = (commit) => {
      clock.advance(JOBS_LOOK_INTERVAL_MS);
      return jobs.get(commit) ?? NOT_LISTED;
    };
    jobs.set(OF_THIRD, jobsWait("unit"));
    const firstAnswer = await look();
    jobs.set(OF_THIRD, NO_JOB_WAITS);
    expect(await look()).toBe(firstAnswer);
    expect(await lookLater(JOBS_LOOK_INTERVAL_MS - 1)).toBe(firstAnswer);
    expect(checks.askedForJobs).toHaveLength(2);
    expect(await lookLater(1)).toEqual(seen([], 0));
    expect(checks.askedForJobs).toHaveLength(4);
  });

  it("counts nothing when asked again within the minute, however often", async () => {
    const { jobs, look, lookLater } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsWait("unit"));
    for (let time = 0; time < 5; time++) expect(await look()).toEqual(seen([], 1));
    expect(await lookLater()).toEqual(seen([], 1));
    for (let time = 0; time < 5; time++) expect(await look()).toEqual(seen([], 1));
    expect(await lookLater()).toEqual(seen(["unit"], 1));
  });

  it("is taken anew when the clock was set back since the last one", async () => {
    const { checks, look, lookLater } = await lookWithThirdAndFirstSent();
    await look();
    await lookLater(-1);
    expect(checks.askedForJobs).toHaveLength(4);
  });
});

describe("a look that several ask for at once", () => {
  it("asks the forge once, counts one look and answers all of them", async () => {
    const { checks, jobs, look, lookLater } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsWait("unit"));
    const lookTogether = () => Promise.all([lookLater(), look(), look()]);
    for (let time = 1; time <= 2; time++) {
      expect(await lookTogether()).toEqual([seen([], 1), seen([], 1), seen([], 1)]);
      expect(checks.askedForJobs).toHaveLength(2 * time);
    }
    expect(await look()).toEqual(seen([], 1));
  });

  it("fails for all of them when the store fails once, and the next one is taken at once", async () => {
    const { store, checks, look } = await lookWithThirdAndFirstSent();
    const broken = new Error("The disk is full.");
    store.beforeTransaction = () => {
      store.beforeTransaction = () => {};
      throw broken;
    };
    const asked = await Promise.allSettled([look(), look()]);
    expect(asked).toEqual([
      { status: "rejected", reason: broken },
      { status: "rejected", reason: broken },
    ]);
    expect(await look()).toEqual(seen([], 0));
    expect(checks.askedForJobs).toHaveLength(2);
  });
});

describe("a look with a question that the forge does not answer", () => {
  it("tells nothing stuck, starts the count again, and is told as a trouble until a look is answered", async () => {
    const { checks, jobs, troubles, look, lookLater, takeAskedForJobs } = await lookWithThirdAndFirstSent();
    jobs.set(OF_THIRD, jobsWait("unit")).set(OF_FIRST, jobsWait("static"));
    await look();
    await lookLater();
    expect(troubles.lastToldOf(ABOUT_JOBS_ASKED)).toEqual([]);
    takeAskedForJobs();

    checks.failNextReadings(1);
    expect(await lookLater()).toEqual(FORGE_COULD_NOT_SAY);
    expect(await look()).toEqual(FORGE_COULD_NOT_SAY);
    expect(takeAskedForJobs()).toEqual([OF_THIRD]);
    expect(troubles.kindOfEachSubject.get(ABOUT_JOBS_ASKED)).toBe("ended");
    expect(troubles.lastToldOf(ABOUT_JOBS_ASKED)).toEqual([
      `the jobs that boros asked of the forge could not be read, those of the commit ${OF_THIRD} of the project shop, and none is told stuck: The remote gave no answer about the checks of the commit ${OF_THIRD}.`,
    ]);

    expect(await lookLater()).toEqual(seen([], 2));
    expect(troubles.lastToldOf(ABOUT_JOBS_ASKED)).toEqual([]);
    expect(await lookLater()).toEqual(seen([], 2));
    expect(await lookLater()).toEqual(seen(["unit", "static"], 2));
  });

  it("ends the trouble with a look that found a job running", async () => {
    const { checks, jobs, troubles, look, lookLater } = await lookWithThirdAndFirstSent();
    checks.failNextReadings(1);
    await look();
    jobs.set(OF_THIRD, jobsRun(1));
    expect(await lookLater()).toEqual(seen([], 0, 1));
    expect(troubles.lastToldOf(ABOUT_JOBS_ASKED)).toEqual([]);
  });

  it("tells nothing of the forge when there was no commit to ask about", async () => {
    const { looks, checks, troubles, look, lookLater } = lookWithNoRoundSent();
    expect(await look()).toEqual(seen([], 0));
    expect(troubles.told).toEqual([]);

    checks.holdNext(1);
    checks.failNextReadings(1);
    const judging = looks.watchCommitsJudged(checks).judge(PROJECT_CHECKED_ONCE_WHOLE, OF_TRUNK);
    expect(await lookLater()).toEqual(FORGE_COULD_NOT_SAY);
    checks.letGo();
    await judging;
    expect(await lookLater()).toEqual(seen([], 0));
    expect(troubles.lastToldOf(ABOUT_JOBS_ASKED)).toHaveLength(1);
  });
});

describe("the watch on the commits that are judged", () => {
  it.each(["judge", "judgeTrunk"] as const)("hands on to %s all that it is asked with", async (question) => {
    const { looks, checks } = lookWithNoRoundSent();
    const asked: unknown[][] = [];
    const answer = { kind: "passed" } as const;
    checks[question] = async (...question) => {
      asked.push(question);
      return answer;
    };
    const others = [() => false, () => {}] as const;
    const judged = looks
      .watchCommitsJudged(checks)
      [question](PROJECT_CHECKED_ONCE_WHOLE, OF_TRUNK, ...others);
    expect(await judged).toBe(answer);
    expect(asked).toEqual([[PROJECT_CHECKED_ONCE_WHOLE, OF_TRUNK, ...others]]);
  });

  it("asks the forge what the jobs of a commit do, as before", async () => {
    const { looks, checks, jobs } = lookWithNoRoundSent();
    jobs.set(OF_TRUNK, jobsWait("unit"));
    const watched = looks.watchCommitsJudged(checks);
    expect(await watched.readJobsOfCommit(PROJECT_CHECKED_ONCE_WHOLE, OF_TRUNK)).toEqual(jobsWait("unit"));
  });
});
