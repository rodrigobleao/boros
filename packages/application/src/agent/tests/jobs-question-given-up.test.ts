import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { JobsOfCommit } from "../../gates/remote-checks.ts";
import type { Application } from "../../ports.ts";
import { originOfProject } from "../../project/origin-of-project.ts";
import { FakeChecks, tellOneJobWaitsBehindRunning } from "../../testing/checks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { until } from "../../testing/requests.ts";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../closing.ts";
import { giveUpLongWaitsOnPause, watchForPause } from "../waits-under-pause.ts";

const COMMIT = CommitIdSchema.parse("a".repeat(40));
const JOB_WAITS = tellOneJobWaitsBehindRunning(COMMIT);

class ChecksWithJobsAnsweredByHand extends FakeChecks {
  readonly answer = Promise.withResolvers<JobsOfCommit>();

  override async readJobsOfCommit(...asked: Parameters<FakeChecks["readJobsOfCommit"]>) {
    await super.readJobsOfCommit(...asked);
    return this.answer.promise;
  }
}

function wrapForClosing(app: Application) {
  const closing = new Closing();
  return { wrapped: giveUpLongWaitsOnClosing(app, closing), stop: () => closing.beginClosing() };
}

function wrapForPause(app: Application) {
  let isPaused = false;
  const stop = () => {
    isPaused = true;
  };
  return {
    wrapped: giveUpLongWaitsOnPause(
      app,
      watchForPause({ origin: originOfProject(TEST_PROJECT), known: new Set() }, async () => isPaused),
    ),
    stop,
  };
}

describe.each([
  { stopped: "a boros that closes", wrap: wrapForClosing },
  { stopped: "a project that is paused", wrap: wrapForPause },
])("the question of what the jobs of a commit do, under $stopped", ({ wrap }) => {
  const askWrapped = () => {
    const checks = new ChecksWithJobsAnsweredByHand();
    const { wrapped, stop } = wrap(testApplication({ checks }));
    return { checks, stop, ask: () => wrapped.checks.readJobsOfCommit(TEST_PROJECT, COMMIT) };
  };

  it("is answered as the forge answers it until then", async () => {
    const { checks, ask } = askWrapped();
    checks.answer.resolve(JOB_WAITS);
    expect(await ask()).toEqual(JOB_WAITS);
    expect(checks.askedForJobs).toEqual([COMMIT]);
  });

  it("fails as the forge fails it until then", async () => {
    const { checks, ask } = askWrapped();
    checks.answer.reject(new Error("The forge is away."));
    await expect(ask()).rejects.toThrow(new Error("The forge is away."));
  });

  it("is given up when that begins while the forge is asked, whatever it answers", async () => {
    const { checks, stop, ask } = askWrapped();
    const asking = ask();
    const givenUp = expect(asking).rejects.toBeInstanceOf(WaitGivenUp);
    await until(() => checks.askedForJobs.length === 1);
    stop();
    checks.answer.resolve(JOB_WAITS);
    await givenUp;
  });

  it("is given up and not asked of the forge once that has begun", async () => {
    const { checks, stop, ask } = askWrapped();
    stop();
    await expect(ask()).rejects.toBeInstanceOf(WaitGivenUp);
    expect(checks.askedForJobs).toEqual([]);
  });
});
