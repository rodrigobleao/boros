import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeDefectIssues } from "./testing/defect-issues.ts";
import {
  applicationWhoseReadingFindsDefects,
  mendingStreamsOf,
  PROJECT_WITH_BOTH,
  reportsOf,
} from "./testing/defects-found.ts";
import { TEST_PROJECT } from "./testing/fakes.ts";
import { openOwn } from "./testing/own.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import {
  DEFECT,
  READ_AGAIN_POLICY,
  reportsOfDefectsIn,
  SECOND_READER,
  secondVerdictsIn,
} from "./testing/second-readings.ts";

describe("the defects that a second reading finds in a change that boros asked for itself", () => {
  it.each([
    ["told in an issue of a project that has issues", PROJECT_WITH_BOTH, true],
    [
      "kept in the log of a project that has none",
      ProjectConfigSchema.parse({ ...TEST_PROJECT, improve: {} }),
      false,
    ],
  ])(
    "open no further request when the change read was made to mend others: it is read once, and they are %s",
    async (_where, project, hasIssues) => {
      const everyTier = PolicySchema.parse({
        ...READ_AGAIN_POLICY,
        secondReading: { tiers: ["T0", "T1", "T2", "T3"], route: SECOND_READER },
      });
      const app = applicationWhoseReadingFindsDefects({ project, policy: everyTier });
      app.world.onChange = () => ({ paths: ["src/model.ts"], lines: 12 });
      app.world.onReview = ({ route }) =>
        route.runtime === SECOND_READER.runtime
          ? { verdict: "reject", findings: [DEFECT] }
          : { verdict: "approve", findings: [] };
      await plan(app, stream, oneStep);
      await runUntilIdle(app);

      const [mending = stream, ...others] = await mendingStreamsOf(app);
      expect(others).toEqual([]);
      expect(await reportsOf(app)).toEqual([{ kind: "request", stream: mending }]);
      const history = await historyOf(app, mending);
      expect((await statusOf(app, mending)).status).toBe("merged");
      expect(secondVerdictsIn(history)).toEqual([{ kind: "defects_found", findings: [DEFECT] }]);
      const place = FakeDefectIssues.placeOf(mending);
      expect(reportsOfDefectsIn(history)).toEqual([
        hasIssues ? { kind: "issue", place } : { kind: "nowhere" },
      ]);
      expect([...app.defectIssues.held.keys()]).toEqual(hasIssues ? [mending] : []);
    },
  );

  it.each([
    {
      ends: "become a request when boros asked for the change read on other grounds",
      grounds: ["gate: tests » refused work 2 times", "long: stream-3 » took 9 sessions"],
      requests: 1,
      issues: 0,
    },
    {
      ends: "open no further request when a second reading is only one of the grounds of the change read",
      grounds: [
        "gate: tests » refused work 2 times",
        "second reading: stream-3 » found 1 defect in the trunk at 0123456789",
      ],
      requests: 0,
      issues: 1,
    },
  ])("$ends", async ({ grounds, requests, issues }) => {
    const app = applicationWhoseReadingFindsDefects({ project: PROJECT_WITH_BOTH });
    app.world.onChange = () => ({ paths: ["src/model.ts"], lines: 12 });
    const policy = PolicySchema.parse({
      ...READ_AGAIN_POLICY,
      secondReading: { tiers: ["T1"], route: SECOND_READER },
    });
    await openOwn(app, stream, grounds);
    await runUntilIdle({ ...app, policy });

    expect(await mendingStreamsOf(app)).toHaveLength(requests);
    expect(app.defectIssues.held.size).toBe(issues);
  });
});
