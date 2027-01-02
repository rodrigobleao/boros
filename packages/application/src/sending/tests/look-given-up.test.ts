import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../../agent/closing.ts";
import { giveUpLongWaitsOnPause, watchForPause } from "../../agent/waits-under-pause.ts";
import type { Application } from "../../ports.ts";
import { originOfProject } from "../../project/origin-of-project.ts";
import {
  ABOUT_JOBS_ASKED,
  jobsWait,
  lookWithThirdAndFirstSent,
  OF_FIRST,
  OF_THIRD,
} from "../../testing/looks-at-jobs.ts";
import { TEST_PROJECT } from "../../testing/projects.ts";

function wrapForClosing(app: Application) {
  const closing = new Closing();
  return { checks: giveUpLongWaitsOnClosing(app, closing).checks, stop: () => closing.beginClosing() };
}

function wrapForPause(app: Application) {
  let isPaused = false;
  const isHeldByPause = async () => isPaused;
  const stop = () => {
    isPaused = true;
  };
  const pause = watchForPause({ origin: originOfProject(TEST_PROJECT), known: new Set() }, isHeldByPause);
  return { checks: giveUpLongWaitsOnPause(app, pause).checks, stop };
}

const UNIT_STUCK = { kind: "seen", stuck: ["unit"], jobsWaiting: 1, jobsRunning: 0 };

describe.each([
  { stopped: "boros closes", wrap: wrapForClosing },
  { stopped: "its project is paused", wrap: wrapForPause },
])("a look in the middle of which $stopped", ({ wrap }) => {
  const lookTwiceAndStopAtThird = async () => {
    const looking = await lookWithThirdAndFirstSent();
    const { jobs, checks, parts, looks, look, lookLater } = looking;
    jobs.set(OF_THIRD, jobsWait("unit"));
    await look();
    await lookLater();
    looking.takeAskedForJobs();
    const wrapped = wrap(parts);
    const { onJobs } = checks;
    checks.onJobs = (commit) => {
      checks.onJobs = onJobs;
      wrapped.stop();
      return onJobs(commit);
    };
    return { ...looking, lookOfStopped: () => looks.tellStuckJobsNow(wrapped.checks) };
  };

  it("is given up, is told as no trouble, and counts as no look", async () => {
    const { clock, troubles, look, lookOfStopped, takeAskedForJobs } = await lookTwiceAndStopAtThird();
    clock.advance(60_000);
    await expect(lookOfStopped()).rejects.toBeInstanceOf(WaitGivenUp);
    expect(takeAskedForJobs()).toEqual([OF_THIRD]);
    expect(troubles.lastToldOf(ABOUT_JOBS_ASKED)).toEqual([]);
    expect(await look()).toEqual(UNIT_STUCK);
  });

  it("is taken anew for whoever joined one that another gave up", async () => {
    const { clock, look, lookOfStopped, takeAskedForJobs } = await lookTwiceAndStopAtThird();
    clock.advance(60_000);
    const asked = await Promise.allSettled([lookOfStopped(), look(), lookOfStopped(), look()]);
    expect(asked).toEqual([
      { status: "rejected", reason: expect.any(WaitGivenUp) },
      { status: "fulfilled", value: UNIT_STUCK },
      { status: "fulfilled", value: UNIT_STUCK },
      { status: "fulfilled", value: UNIT_STUCK },
    ]);
    expect(takeAskedForJobs()).toEqual([OF_THIRD, OF_THIRD, OF_FIRST]);
  });
});
