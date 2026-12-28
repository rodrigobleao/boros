import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { FakeChecks } from "../testing/checks.ts";
import { APPROVED } from "../testing/endings.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { historyOf, letWorkSettle, oneStep, plan, statusOf, until } from "../testing/requests.ts";

const oneReadPlace = PolicySchema.parse({
  ...TEST_POLICY,
  maxConcurrentStreams: 1,
  review: { fromTier: "T0" },
});
const projectAskingAfterEveryStep = (everyStep: boolean) =>
  ProjectConfigSchema.parse({
    ...TEST_PROJECT,
    remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
    checks: { repository: "acme/shop", everyStep },
  });

const [first, second] = [StreamIdSchema.parse("stream-1"), StreamIdSchema.parse("stream-2")];

describe("a stream whose checks at the remote answer while the only place is taken", () => {
  it.each([
    { of: "its whole change", everyStep: false, waiting: { status: "checking" } },
    { of: "its step", everyStep: true, waiting: { status: "verifying", awaits: "checks" } },
  ])(
    "goes on at once with what only touches the repository when they are of $of, and starts its review only after the run that took the place ends",
    async ({ everyStep, waiting }) => {
      const checks = new FakeChecks();
      checks.holdNext(1);
      const app = testApplication({
        project: projectAskingAfterEveryStep(everyStep),
        policy: oneReadPlace,
        checks,
      });
      const said: string[] = [];
      let endTheSecond: () => void = () => {};
      const untilTold = new Promise<void>((resolve) => {
        endTheSecond = () => {
          said.push(`the run of ${second} ends`);
          resolve();
        };
      });
      app.world.onRun = async ({ workspace }) => {
        if (workspace.stream === second) await untilTold;
        return { kind: "succeeded", summary: "done" };
      };
      app.world.onReview = ({ workspace }) => {
        said.push(`the review of ${workspace.stream} starts`);
        return APPROVED;
      };

      await plan(app, first, oneStep);
      await plan(app, second, oneStep);
      const working = runUntilIdle(app);
      await until(
        async () => (await statusOf(app, second)).status === "running" && checks.judged.length === 1,
      );
      expect(await statusOf(app, first)).toMatchObject(waiting);

      checks.letGo();
      await until(async () => (await statusOf(app, first)).status === "assessing");
      await letWorkSettle();
      const kinds = (await historyOf(app, first)).map(({ body }) => body.type);
      expect(kinds.slice(-4)).toEqual(["GatesPassed", "StepSealed", "ChecksAwaited", "GatesPassed"]);
      expect((await statusOf(app, first)).status).toBe("assessing");
      expect(said).toEqual([]);

      endTheSecond();
      await working;
      expect(said.slice(0, 2)).toEqual([`the run of ${second} ends`, `the review of ${first} starts`]);
      expect((await statusOf(app, first)).status).toBe("merged");
      expect((await statusOf(app, second)).status).toBe("merged");
    },
  );
});
