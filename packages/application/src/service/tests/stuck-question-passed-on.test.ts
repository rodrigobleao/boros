import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing, WaitGivenUp } from "../../agent/closing.ts";
import { giveUpLongWaitsOnPause, watchForPause } from "../../agent/waits-under-pause.ts";
import type { JobsOfCommit } from "../../gates/remote-checks.ts";
import { endSilenceOnceForgeAnswers } from "../../notifications/silent-forge.ts";
import type { Application, PendingEffect } from "../../ports.ts";
import { LooksAtJobsAsked } from "../../sending/look-at-jobs-asked.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { stream } from "../../testing/requests.ts";
import { EffectsUnderWay } from "../effects-under-way.ts";

const COMMIT = FakeWorld.commit(1);

const pending: PendingEffect = {
  id: EffectIdSchema.parse("remote"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 7, purpose: "change" }),
};

const notPaused = watchForPause({ origin: pending.origin, known: new Set() }, async () => false);

describe.each<{ wrapper: string; wrap: (app: Application) => Application }>([
  { wrapper: "a boros that may close", wrap: (app) => giveUpLongWaitsOnClosing(app, new Closing()) },
  { wrapper: "a project that may be paused", wrap: (app) => giveUpLongWaitsOnPause(app, notPaused) },
  {
    wrapper: "the watch on the questions to the remote",
    wrap: (app) => new EffectsUnderWay().watchQuestionsToRemote(app, pending),
  },
  {
    wrapper: "the watch on the commits that are judged",
    wrap: (app) => ({ ...app, checks: new LooksAtJobsAsked(app).watchCommitsJudged(app.checks) }),
  },
  { wrapper: "the end of a silence", wrap: (app) => endSilenceOnceForgeAnswers(app, pending) },
])("the question of which jobs are stuck, asked through $wrapper", ({ wrap }) => {
  const askThroughWrapper = (findStuckJobs: (jobs: JobsOfCommit) => readonly string[]) => {
    const checks = new FakeChecks();
    checks.ran(COMMIT, [{ kind: "ends-well-when-run-again", name: "verify" }]);
    const wrapped = wrap(testApplication({ checks })).checks;
    const judging = wrapped.judge(PROJECT_CHECKED_ONCE_WHOLE, COMMIT, undefined, undefined, findStuckJobs);
    return { checks, judging };
  };

  it("reaches the forge, which runs again the job that it calls stuck", async () => {
    const { checks, judging } = askThroughWrapper((jobs) =>
      jobs.kind === "job_waits" ? jobs.waiting.map(({ id }) => id) : [],
    );
    expect(await judging).toEqual({ kind: "passed" });
    expect(checks.ranAgain).toEqual(["verify"]);
  });

  it("ends the wait with what it throws when that wait was given up", async () => {
    const givenUp = new WaitGivenUp();
    const { checks, judging } = askThroughWrapper(() => {
      throw givenUp;
    });
    await expect(judging).rejects.toBe(givenUp);
    expect(checks.ranAgain).toEqual([]);
  });
});
