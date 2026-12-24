import {
  type Application,
  ProjectConfigSchema,
  recordTelling,
  runUntilIdle,
  summaryOver,
} from "@boros/application";
import {
  directoryOf,
  handClock,
  oneStep,
  plan,
  TEST_POLICY,
  TEST_PROJECT,
  tell,
  testApplication,
} from "@boros/application/testing";
import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { overview, RequestSchema, status, submit } from "./commands.ts";
import { DEFAULT_SUMMARY_DAYS } from "./constants.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const DAY_MS = 86_400_000;
const START_MS = 1_000;
const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });

/** Asks for a stream of the blog, which shares the store of the shop, with its one step. */
function planOfBlog(app: Application, name: string) {
  return submit(app, BLOG, RequestSchema.parse({ intent: "Write posts", stream: name, steps: oneStep }));
}

/** Streams in every state that the counts tell apart, merged before, at and inside the last day. */
async function workOfTwoDays() {
  const clock = handClock(START_MS);
  const app = testApplication({ clock });
  await plan(app, id("old"), oneStep);
  await runUntilIdle(app);
  clock.advance(1);
  await plan(app, id("edge"), oneStep);
  await runUntilIdle(app);
  clock.advance(DAY_MS / 2);
  await plan(app, id("recent"), oneStep);
  await runUntilIdle(app);
  clock.advance(DAY_MS / 2);
  await plan(app, id("cancelled"), oneStep);
  await tell(app, id("cancelled"), { type: "CancelStream" });
  await plan(app, id("waiting"), oneStep);
  return app;
}

describe("boros status", () => {
  it("opens with the streams under way and those merged in the last day, then lists the streams", async () => {
    const app = await workOfTwoDays();
    const lines = await status(app, TEST_PROJECT);
    expect(lines[0]).toBe("1 under way, 2 merged in the last 24 hours");
    expect(lines.slice(1)).toEqual(await overview(app));
    expect(lines).toHaveLength(6);
  });

  it("counts as merged in the last day what the summary of the last day says reached the trunk", async () => {
    const app = await workOfTwoDays();
    const found = await summaryOver(app, TEST_PROJECT, DEFAULT_SUMMARY_DAYS);
    expect(found.merged.map((each) => each.stream)).toEqual([id("edge"), id("recent")]);
    expect((await status(app, TEST_PROJECT))[0]).toBe(
      `1 under way, ${found.merged.length} merged in the last 24 hours`,
    );
  });

  it("says zero of both, and lists nothing, when there is no stream", async () => {
    const app = testApplication({ clock: handClock(START_MS) });
    expect(await status(app, TEST_PROJECT)).toEqual(["0 under way, 0 merged in the last 24 hours"]);
  });

  it("counts the streams of its project alone, as the summary does, and lists every stream", async () => {
    const app = {
      ...testApplication({ clock: handClock(START_MS) }),
      projects: directoryOf(TEST_PROJECT, BLOG),
    };
    await plan(app, id("books"), oneStep);
    await planOfBlog(app, "post");
    await runUntilIdle(app);
    await planOfBlog(app, "draft");

    const ofShop = await status(app, TEST_PROJECT);
    const ofBlog = await status(app, BLOG);
    expect(ofShop[0]).toBe("0 under way, 1 merged in the last 24 hours");
    expect(ofBlog[0]).toBe("1 under way, 1 merged in the last 24 hours");
    expect((await summaryOver(app, BLOG, DEFAULT_SUMMARY_DAYS)).merged).toHaveLength(1);
    expect(ofShop.slice(1)).toEqual(await overview(app));
    expect(ofBlog.slice(1)).toHaveLength(3);
  });

  it("says on one line why a stream was parked by its gate, when what the gate printed spans several", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, replan: { times: 0 } });
    const app = testApplication({ policy, clock: handClock(START_MS) });
    app.world.onGates = () => ({
      kind: "failed",
      gate: "tests",
      detail: "\n\u001b[31mFAIL\u001b[39m a.test.ts\n  expected 2",
    });
    await plan(app, id("books"), oneStep);
    await runUntilIdle(app);
    expect(await overview(app)).toEqual([
      expect.stringContaining(
        "books  parked: attempts_exhausted. The gate tests failed. It reported: FAIL a.test.ts expected 2  (",
      ),
    ]);
  });

  it("ends with the troubles that are open, the one told first first, each on its line", async () => {
    const clock = handClock(START_MS);
    const app = testApplication({ clock });
    await plan(app, id("books"), oneStep);
    await recordTelling(app, "the quota of claude", ["Claude Code is not signed in."]);
    clock.advance(60_000);
    await recordTelling(app, "what is asked of the project shop", ["GitHub answered 401."]);
    clock.advance(60_000);
    await recordTelling(app, "the quota of claude", ["Claude Code is not signed in."]);

    const lines = await status(app, TEST_PROJECT);
    expect(lines.slice(0, 2)).toEqual([
      "1 under way, 0 merged in the last 24 hours",
      ...(await overview(app)),
    ]);
    expect(lines.slice(2)).toEqual([
      "2 open troubles, the oldest first:",
      "  the quota of claude: Claude Code is not signed in. (first told 1970-01-01T00:00:01.000Z, last told 1970-01-01T00:02:01.000Z)",
      "  what is asked of the project shop: GitHub answered 401. (first told 1970-01-01T00:01:01.000Z, last told 1970-01-01T00:01:01.000Z)",
    ]);
    await recordTelling(app, "the quota of claude", []);
    expect((await status(app, TEST_PROJECT)).slice(2)).toEqual([
      "1 open trouble, the oldest first:",
      "  what is asked of the project shop: GitHub answered 401. (first told 1970-01-01T00:01:01.000Z, last told 1970-01-01T00:01:01.000Z)",
    ]);
    // Told no more for the days of the policy, the last one is over too, and no title is left.
    clock.advance(app.policy.troubles.forgetAfterDays * DAY_MS);
    expect(await status(app, TEST_PROJECT)).toHaveLength(2);
  });
});
