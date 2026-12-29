import { ProjectConfigSchema, runUntilIdle } from "@boros/application";
import {
  ChecksAnsweredByHand,
  directoryOf,
  handClock,
  oneStep,
  PROJECT_CHECKED_ONCE_WHOLE,
  plan,
  TEST_PROJECT,
  tell,
  testApplication,
  workUntilForgeAskedAboutEach,
} from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { COMMIT, stored, USAGE } from "../../testing/stored-events.ts";
import { overview } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const ONE_SESSION = "(1 session, 1.1k tokens, $0.01, 0s)  $0.01 spent, forecast $50.00";
const NOTHING_SPENT = "$0.00 spent, forecast $50.00";

const id = (name: string) => StreamIdSchema.parse(name);

describe("boros status, of the streams that are ready to enter the trunk", () => {
  it("says which one is checked on top of the trunk and which waits for it, and nothing of a line for the others", async () => {
    const checks = new ChecksAnsweredByHand();
    const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, checks });
    const work = await workUntilForgeAskedAboutEach(app, checks, [id("books"), id("prices")]);
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");
    checks.answerQuestion(1);
    await checks.untilAsked(3);
    checks.answerQuestion(0);
    await plan(app, id("stock"), oneStep);
    await tell(app, id("stock"), { type: "CancelStream", why: "Dropped." });
    await plan(app, id("orders"), oneStep);
    await work.lookAgain();
    expect(await overview(app)).toEqual([
      `books  integrating, 2 of 2 in the line to the trunk  ${ONE_SESSION}`,
      `prices  reverifying, 1 of 2 in the line to the trunk  ${ONE_SESSION}`,
      `stock  parked: cancelled. Dropped.  ${NOTHING_SPENT}`,
      `orders  running, step 1 of 1, attempt 1  ${NOTHING_SPENT}`,
    ]);

    checks.answerQuestion(2);
    await checks.untilAsked(4);
    expect(await overview(app)).toEqual([
      `books  reverifying, 1 of 1 in the line to the trunk  ${ONE_SESSION}`,
      `prices  merged at 0000000000  ${ONE_SESSION}`,
      `stock  parked: cancelled. Dropped.  ${NOTHING_SPENT}`,
      `orders  running, step 1 of 1, attempt 1  ${NOTHING_SPENT}`,
    ]);

    checks.passAllFromNowOn();
    await work.endRunOf(id("orders"));
    await work.working;
  });

  it("says that a stream alone in the line is 1 of 1, while its integration waits for its next try", async () => {
    const app = testApplication({ clock: handClock() });
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await plan(app, id("books"), oneStep);
    await runUntilIdle(app);
    expect(await overview(app)).toEqual([
      `books  integrating, 1 of 1 in the line to the trunk  ${ONE_SESSION}`,
    ]);
  });

  it("counts from 1 in each project of each organization, and lists the streams of all of them", async () => {
    const blog = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
    const shopOfRival = ProjectConfigSchema.parse({ ...TEST_PROJECT, organization: "rival" });
    const app = {
      ...testApplication({ clock: handClock() }),
      projects: directoryOf(TEST_PROJECT, blog, shopOfRival),
    };
    const upToTheTrunk = [
      { type: "StreamPlanned", intent: "Sell books", plan: oneStep },
      { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
      { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "done" },
      { type: "GatesPassed", purpose: "step" },
      { type: "StepSealed", step: 0, commit: COMMIT },
      { type: "ChangeAssessed", head: COMMIT, tier: "T0", because: "only text", files: 1, lines: 1 },
    ];
    for (const { stream, ...project } of [
      { stream: id("books"), project: "shop", organization: "acme" },
      { stream: id("post"), project: "blog", organization: "acme" },
      { stream: id("rival-books"), project: "shop", organization: "rival" },
      { stream: id("prices"), project: "shop", organization: "acme" },
    ]) {
      const events = upToTheTrunk.map((body, index) => stored(body, index + 1, { stream, ...project }));
      await app.store.transaction((tx) => tx.append(events));
    }
    const consumed = "(1 session, 2.0k tokens, $0.12, 1m 5s)";
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toEqual([
      "2 under way, 0 merged in the last 24 hours",
      `books  integrating, 1 of 2 in the line to the trunk  ${consumed}`,
      `prices  integrating, 2 of 2 in the line to the trunk  ${consumed}`,
      `post  integrating, 1 of 1 in the line to the trunk  ${consumed}`,
      `rival-books  integrating, 1 of 1 in the line to the trunk  ${consumed}`,
    ]);
  });
});
