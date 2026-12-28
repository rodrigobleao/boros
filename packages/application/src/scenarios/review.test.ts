import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP, CALLS_OF_LOOKING_FOR_A_GUIDE } from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});

/** A change to what the project depends on, which the usual policy sends to a review. */
const risky = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

describe("a change of ordinary code", () => {
  it("enters the trunk without a review", async () => {
    const app = testApplication({ policy: withReviewer });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log.some((line) => line.startsWith("review"))).toBe(false);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is committed saying who did the work", async () => {
    const policy = PolicySchema.parse({
      routes: { implement: { runtime: "claude", model: "claude-sonnet-5-5" } },
    });
    const app = testApplication({ policy });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.madeBy).toEqual(["claude/claude-sonnet-5-5"]);
  });
});

describe("a change that the policy wants reviewed", () => {
  it("is read by the reviewer, which may change nothing, before it enters the trunk", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = risky;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "review stream-1 round 1",
      "merge stream-1",
    ]);
    const review = app.world.requests[1];
    expect(review).toMatchObject({ access: "read", route: reviewer });
    expect(review?.answer).toMatchObject({ required: ["verdict", "findings"] });
    expect(review?.brief.opening).toContain("What the change is for:\nSell books");
    expect(review?.brief.opening).toContain("1. Add the model");
    expect(review?.brief.opening).toContain("git diff main...HEAD\nIts risk tier is T2.");
    expect(review?.brief.opening).toContain("Leave style to the linter.");
    expect(app.world.opened).toEqual(["prepare stream-1", "prepare stream-1"]);
  });

  it("goes back with what the review found, is fixed in the same workspace and session, and is read again", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = risky;
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const fix = app.world.requests[2];
    expect(app.world.log.filter((line) => line.startsWith("review"))).toEqual([
      "review stream-1 round 1",
      "review stream-1 round 2",
    ]);
    // Each review is followed by a clean workspace, so nothing a reviewer left gets into the next commit.
    expect(app.world.opened).toEqual([
      "prepare stream-1",
      "prepare stream-1",
      "reopen stream-1",
      "prepare stream-1",
    ]);
    expect(fix?.session).toBe(`session-of-${app.world.requests[0]?.run.id}`);
    expect(fix?.brief.followUp).toContain(
      "1. src/model.ts:12: The price is rounded before the discount is applied.\n   What shows it: priceOf(10.05, 0.5) gives 5.03",
    );
    expect(fix?.brief.opening).toContain("A review of it found these problems:");
    expect(fix?.brief.opening).toMatch(
      /\nFix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem\.$/m,
    );
    expect((await statusOf(app, stream)).status).toBe("merged");

    // The first reading looks at everything. The second looks at what the first found, and no further.
    const [firstReview, secondReview] = app.world.requests.filter((request) => request.purpose === "review");
    expect(firstReview?.brief.opening).not.toContain("earlier review");
    expect(secondReview?.brief.opening).toContain(
      "The earlier review found these problems:\n1. src/model.ts:12: The price is rounded before the discount is applied.",
    );
    expect(secondReview?.brief.opening).toContain("A problem somewhere else");
  });

  it("is parked, with the trunk untouched, when the reviews keep finding problems", async () => {
    const app = testApplication({ policy: withReviewer });
    const trunkBefore = app.world.trunk;
    app.world.onChange = risky;
    app.world.onReview = () => ({ verdict: "reject", findings: [finding] });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "review_not_converging" });
    expect(app.world.log.filter((line) => line.startsWith("review"))).toHaveLength(2);
    expect(app.world.trunk).toBe(trunkBefore);
  });

  it("is handed to the strongest model when the reviews keep finding problems and the policy names one", async () => {
    const rescue = { runtime: "fake", model: "the-strongest" };
    const policy = PolicySchema.parse({ ...withReviewer, routes: { ...withReviewer.routes, rescue } });
    const app = testApplication({ policy });
    app.world.onChange = risky;
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews <= 2 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const runs = app.world.requests.filter((request) => request.access === "write");
    expect(runs.map((request) => request.route.model)).toEqual([undefined, undefined, "the-strongest"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.madeBy.at(-1)).toBe("fake/the-strongest");
  });

  it("is read again when a rejection names no problem: it sends nothing back and approves nothing", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = risky;
    let reviews = 0;
    app.world.onReview = () => ({ verdict: ++reviews === 1 ? "reject" : "approve", findings: [] });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const failed = (await historyOf(app, stream)).find((event) => event.body.type === "ReviewFailed");
    expect(failed?.body).toMatchObject({ why: "The reviewer rejected the change and named no problem." });
    expect(app.world.log.filter((line) => line.startsWith("run"))).toHaveLength(1);
    expect(reviews).toBe(2);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("keeps a long finding, cut to size, instead of losing the review", async () => {
    const app = testApplication({
      policy: PolicySchema.parse({ ...withReviewer, review: { maxRounds: 1 } }),
    });
    app.world.onChange = risky;
    app.world.onReview = () => ({
      verdict: "reject",
      findings: [{ ...finding, evidence: "e".repeat(5_000) }],
    });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const rejected = (await historyOf(app, stream)).find((event) => event.body.type === "ReviewRejected");
    expect(rejected?.body).toMatchObject({
      findings: [{ evidence: expect.stringMatching(/^e{594} \[cut\]$/) }],
    });
  });

  it("keeps a finding whose path is too long, with the path cut to what an event holds", async () => {
    const app = testApplication({
      policy: PolicySchema.parse({ ...withReviewer, review: { maxRounds: 1 } }),
    });
    app.world.onChange = risky;
    app.world.onReview = () => ({ verdict: "reject", findings: [{ ...finding, path: "p".repeat(5_000) }] });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const rejected = (await historyOf(app, stream)).find((event) => event.body.type === "ReviewRejected");
    expect(rejected?.body).toMatchObject({ findings: [{ path: "p".repeat(400) }] });
  });

  it("is read again when the reviewer ends without a verdict, and never enters the trunk unread", async () => {
    const app = testApplication({ policy: withReviewer });
    const trunkBefore = app.world.trunk;
    app.world.onChange = risky;
    app.world.onReview = () => ({ kind: "failed", why: "the reviewer crashed" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log.filter((line) => line.startsWith("review"))).toHaveLength(2);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "review_failed",
      detail: "The review ended 2 times without a verdict.",
    });
    expect(app.world.trunk).toBe(trunkBefore);
  });

  it("enters the trunk when the reviewer fails once and approves when asked again", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = risky;
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { kind: "failed", why: "the service is down" } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("counts an answer of the reviewer that is not a verdict as no verdict", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = risky;
    app.world.onAnswer = () => ({ opinion: "looks fine" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "review_failed" });
  });

  it("waits for a reviewer that is out of quota, and is read when the reviewer takes work again", async () => {
    const clock = handClock();
    const app = testApplication({ policy: withReviewer, clock });
    app.world.onChange = risky;
    app.world.remembers = false;
    const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    let asked = 0;
    app.world.onReview = () =>
      ++asked === 1
        ? { kind: "postponed", why: "out of quota", until: resetsAt }
        : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("reviewing");
    expect(await nextWake(app)).toBe(resetsAt);

    clock.advance(30 * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await nextWake(app)).toBeUndefined();
  });
});

const CALLS_OF_THE_REVIEW = CALLS_OF_LOOKING_FOR_A_GUIDE + 2;
const CALLS_WITH_A_REVIEW = CALLS_OF_A_STEP + CALLS_OF_THE_REVIEW + CALLS_FROM_THE_TRUNK_ON;

describe("the process dying at any call, with a change that is reviewed", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const world = new FakeWorld();
    world.onChange = risky;
    const calls = await callsIn(testApplication({ world, policy: withReviewer }), async (app) => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_REVIEW);
  });

  it.each(everyDeath(CALLS_WITH_A_REVIEW))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, reviewed once",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      world.onChange = risky;
      const first = testApplication({ store, world, policy: withReviewer, ids: sequentialIds("first") });
      const dying = mortal(first, death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, policy: withReviewer, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      expect(world.log.filter((line) => line.startsWith("review"))).toHaveLength(1);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
