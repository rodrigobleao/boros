import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER } from "../testing/ladder-end.ts";
import { FakeRecords } from "../testing/records.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const STOP = { answer: "stop", why: "See /home/ana/notes.txt: the shop keeps no price." };
const PARKED_WITH_SENTENCE = { status: "parked", reason: "attempts_exhausted", detail: STOP.why };
const PROJECT_WITH_RECORDS = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  pullRequests: { repository: "acme/shop" },
});

function applicationWhoseAnalystStops(records = new FakeRecords()) {
  const project = PROJECT_WITH_RECORDS;
  const app = testApplication({ policy: POLICY_OF_SHORT_LADDER, project, records });
  app.world.onAnalyze = () => STOP;
  return app;
}

describe("what is told outside of a stream that its analyst stopped at the end of the ladder", () => {
  it("is the sentence of boros for the reason of the park, and no word of the analyst", async () => {
    const app = applicationWhoseAnalystStops();
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "expected 2, got 3" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject(PARKED_WITH_SENTENCE);
    expect(app.world.notices).toMatchObject([
      {
        ending: "parked",
        reason: "attempts_exhausted",
        detail: "the work on one of its steps failed as many times as it may.",
      },
    ]);
    expect(JSON.stringify(app.world.notices)).not.toMatch(/ana\/notes|keeps no price/);
  });

  it("is the clash, at the record of its change, when the ladder ended on one", async () => {
    const records = new FakeRecords();
    const app = applicationWhoseAnalystStops(records);
    app.world.onIntegrate = () => ({ kind: "conflict" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject(PARKED_WITH_SENTENCE);
    expect(records.closings).toEqual([
      {
        head: "boros/checks/stream-1",
        reason:
          "boros will not take this change into the trunk: the trunk refused the change because other work changed the same lines first.",
      },
    ]);
  });
});
