import type { JobsToldStuck, StreamCommand, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilRemoteIsAsked } from "../../testing/both-rounds-by-hand.ts";
import {
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../../testing/checked-projects.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { first, second, third } from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { historyOf, statusOf, stream } from "../../testing/requests.ts";
import {
  askThirdFirstAndSecond,
  commitSent,
  giveCommand,
  lastRoundAskedBy,
  ONE_JOB_STUCK,
  recordLastRoundToldStuck,
  recordRoundSent,
  recordStuckRoundWentOn,
} from "../../testing/rounds-asked.ts";
import { findJobsToldStuckNow } from "../jobs-told-stuck.ts";

const TWO_JOBS_STUCK: JobsToldStuck = {
  stuckJobs: ["static", "mutation (3)"],
  jobsWaiting: 5,
  jobsRunning: 0,
};

async function readJobsStuck(app: TestApplication, ...streams: StreamId[]) {
  const logs = streams.map(async (id) => ({
    id,
    history: await historyOf(app, id),
    state: await statusOf(app, id),
  }));
  return [...(await findJobsToldStuckNow(app, await Promise.all(logs)))];
}

async function sendThirdAndTellItStuck(project = PROJECT_CHECKED_ONCE_WHOLE) {
  const { app } = await askThirdFirstAndSecond(project);
  await recordRoundSent(app, third, commitSent("a"));
  await recordLastRoundToldStuck(app, third);
  return app;
}

async function giveAccepted(app: TestApplication, command: StreamCommand): Promise<void> {
  expect((await giveCommand(app, third, command)).kind).toBe("accepted");
}

describe("the jobs that are told stuck now", () => {
  it.each([
    ["a step", PROJECT_CHECKED_AFTER_EVERY_STEP],
    ["a whole change", PROJECT_CHECKED_ONCE_WHOLE],
  ])(
    "are, of each stream that waits for a round of %s, its own, and none of a stream never told of",
    async (_of, project) => {
      const app = await sendThirdAndTellItStuck(project);
      await recordRoundSent(app, first, commitSent("b"));
      expect(await readJobsStuck(app, first, second, third)).toEqual([[third, ONE_JOB_STUCK]]);

      await recordLastRoundToldStuck(app, first, TWO_JOBS_STUCK);
      expect(await readJobsStuck(app, first, second, third)).toEqual([
        [first, TWO_JOBS_STUCK],
        [third, ONE_JOB_STUCK],
      ]);
      expect(await readJobsStuck({ ...app, ids: sequentialIds("next") }, third)).toEqual([
        [third, ONE_JOB_STUCK],
      ]);
    },
  );

  it("are those of the checks of a stream that waits for its last gates beside them", async () => {
    const { app, remote, lastGates, working } = await workUntilRemoteIsAsked();
    await recordRoundSent(app, stream, commitSent("a"));
    await recordLastRoundToldStuck(app, stream);
    expect(await readJobsStuck(app, stream)).toEqual([[stream, ONE_JOB_STUCK]]);

    remote.answerAllAskedSince(1);
    lastGates.answerAllAskedSince(1);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await readJobsStuck(app, stream)).toEqual([]);
  });

  it("are none once the log says that the round went on, until it is told stuck anew", async () => {
    const app = await sendThirdAndTellItStuck();
    await recordStuckRoundWentOn(app, third);
    expect(await readJobsStuck(app, third)).toEqual([]);
    await recordLastRoundToldStuck(app, third, TWO_JOBS_STUCK);
    expect(await readJobsStuck(app, third)).toEqual([[third, TWO_JOBS_STUCK]]);
  });

  const refused = { kind: "failed", gate: "static", detail: "expected 2, got 3" } as const;
  it.each([
    ["passed", "assessing", { kind: "passed" }],
    ["refused the change", "ready", { ...refused, certain: true }],
    ["refused it and is asked again", "checking", refused],
    ["could not run", "parked", { ...refused, kind: "could_not_run" }],
  ] as const)("are none once the round %s, though its effect still waits", async (_how, status, outcome) => {
    const app = await sendThirdAndTellItStuck();
    const { ask } = await lastRoundAskedBy(app, third);
    await giveAccepted(app, { type: "ReportGates", ask, outcome });
    expect((await statusOf(app, third)).status).toBe(status);
    expect(await readJobsStuck(app, third)).toEqual([]);
  });

  it("are none of a cancelled stream, nor of the new round it waits for once taken up again, sent or not, until that one is told stuck", async () => {
    const app = await sendThirdAndTellItStuck();
    const stuck = await lastRoundAskedBy(app, third);
    await giveAccepted(app, { type: "CancelStream" });
    expect((await statusOf(app, third)).status).toBe("parked");
    expect(await readJobsStuck(app, third)).toEqual([]);

    await giveAccepted(app, { type: "ResumeStream" });
    expect((await statusOf(app, third)).status).toBe("checking");
    expect((await lastRoundAskedBy(app, third)).id).not.toBe(stuck.id);
    expect(await readJobsStuck(app, third)).toEqual([]);
    await recordRoundSent(app, third, commitSent("c"));
    expect(await readJobsStuck(app, third)).toEqual([]);

    await recordLastRoundToldStuck(app, third, TWO_JOBS_STUCK);
    expect(await readJobsStuck(app, third)).toEqual([[third, TWO_JOBS_STUCK]]);
  });
});
