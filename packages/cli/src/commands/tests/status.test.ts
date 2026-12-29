import { type Application, ProjectConfigSchema, runUntilIdle, summaryOver } from "@boros/application";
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
import { DEFAULT_SUMMARY_DAYS, MAX_STATUS_DETAIL_CHARS } from "../../constants.ts";
import { COMMIT, listed, USAGE } from "../../testing/stored-events.ts";
import { overview, RequestSchema, submit } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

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
    const lines = await listLinesOfProjectStatus(app, TEST_PROJECT);
    expect(lines[0]).toBe("1 under way, 2 merged in the last 24 hours");
    expect(lines.slice(1)).toEqual(await overview(app));
    expect(lines).toHaveLength(6);
  });

  it("counts as merged in the last day what the summary of the last day says reached the trunk", async () => {
    const app = await workOfTwoDays();
    const found = await summaryOver(app, TEST_PROJECT, DEFAULT_SUMMARY_DAYS);
    expect(found.merged.map((each) => each.stream)).toEqual([id("edge"), id("recent")]);
    expect((await listLinesOfProjectStatus(app, TEST_PROJECT))[0]).toBe(
      `1 under way, ${found.merged.length} merged in the last 24 hours`,
    );
  });

  it("says zero of both, and lists nothing, when there is no stream", async () => {
    const app = testApplication({ clock: handClock(START_MS) });
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toEqual([
      "0 under way, 0 merged in the last 24 hours",
    ]);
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

    const ofShop = await listLinesOfProjectStatus(app, TEST_PROJECT);
    const ofBlog = await listLinesOfProjectStatus(app, BLOG);
    expect(ofShop[0]).toBe("0 under way, 1 merged in the last 24 hours");
    expect(ofBlog[0]).toBe("1 under way, 1 merged in the last 24 hours");
    expect((await summaryOver(app, BLOG, DEFAULT_SUMMARY_DAYS)).merged).toHaveLength(1);
    expect(ofShop.slice(1)).toEqual(await overview(app));
    expect(ofBlog.slice(1)).toHaveLength(3);
  });

  it("says that a stream whose steps are all sealed waits for the checks at the remote of its whole change", async () => {
    const app = testApplication({ clock: handClock(START_MS) });
    const waiting = listed([
      { type: "StreamPlanned", intent: "Sell books", plan: oneStep },
      { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
      { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "done" },
      { type: "GatesPassed", purpose: "step" },
      { type: "StepSealed", step: 0, commit: COMMIT },
      { type: "ChecksAwaited", purpose: "change" },
    ]);
    await app.store.transaction((tx) => tx.append(waiting));
    expect(await overview(app)).toEqual([
      expect.stringMatching(/^books {2}waiting for the checks at the remote of its whole change {2}\(/),
    ]);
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
        "books  parked: attempts_exhausted. No try of the step passed. It reported: FAIL a.test.ts expected 2  (",
      ),
    ]);
  });

  async function overviewOfStreamRefusedByGate(printed: string, timesReplanned: number) {
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      maxAttemptsPerStep: 1,
      replan: { times: timesReplanned },
    });
    const app = testApplication({ policy, clock: handClock(START_MS) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: printed });
    app.world.onReplan = () => ({});
    app.world.onAnalyze = () => ({ kind: "failed", why: "the analyst crashed" });
    await plan(app, id("books"), oneStep);
    await runUntilIdle(app);
    const [line = ""] = await overview(app);
    return { app, line };
  }

  it("shows what the gate printed also when a new plan was asked for and none came, and no analyst could be had", async () => {
    const { line } = await overviewOfStreamRefusedByGate("1 failed", 1);
    expect(line).toContain(
      "books  parked: attempts_exhausted. A new plan of what was left was asked for, and none came. The gate tests failed. It reported: 1 failed  (",
    );
  });

  it("cuts the whole of why a stream is parked, what its gate printed included", async () => {
    const { line } = await overviewOfStreamRefusedByGate("w".repeat(1_000), 0);
    const told = "The gate tests failed. It reported: ";
    const room = MAX_STATUS_DETAIL_CHARS - told.length - " [cut]".length;
    expect(line).toContain(`attempts_exhausted. ${told}${"w".repeat(room)} [cut]  (`);
  });

  it("does not show what a gate printed as why a stream was cancelled after it was parked", async () => {
    const { app } = await overviewOfStreamRefusedByGate("1 failed", 0);
    await tell(app, id("books"), { type: "CancelStream", why: "Dropped." });
    expect(await overview(app)).toEqual([expect.stringContaining("books  parked: cancelled. Dropped.  (")]);
  });
});
