import { CommitIdSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});
const finding = {
  path: ".env.production",
  line: 1,
  problem: "The key of the payment service is written in the file.",
  evidence: "Line 1 holds a value that starts with sk_live.",
};

/** A stream whose change holds a secret, which the default policy does not let into the trunk by itself. */
async function held() {
  const app = testApplication({ policy: withReviewer });
  app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

describe("a change above what its request lets into the trunk by itself", () => {
  it("is read by the reviewer, kept on its branch and parked: nobody is asked", async () => {
    const app = testApplication({ policy: withReviewer });
    const trunkBefore = app.world.trunk;
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      at: { status: "integrating" },
    });
    expect(app.world.log).toEqual([
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "review stream-1 round 1",
    ]);
    expect(app.world.trunk).toBe(trunkBefore);
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "needs_authorization" }]);
  });

  it("goes back to work when the reviewer finds a problem, and ends parked only once it was approved", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    let readings = 0;
    app.world.onReview = () =>
      ++readings === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const types = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(types.filter((type) => type === "StreamParked")).toHaveLength(1);
    expect(types.slice(-2)).toEqual(["ReviewPassed", "StreamParked"]);
    expect(readings).toBe(2);
  });

  it("enters the trunk once someone who may lets it in, and that is told to the outside", async () => {
    const app = await held();
    const kept = await statusOf(app, stream);
    const head = kept.status === "parked" && "head" in kept.at ? kept.at.head : undefined;

    expect(await tell(app, stream, { type: "AuthorizeStream" })).toMatchObject({ kind: "accepted" });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: head,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(app.world.trunk).toBe(head);
    expect(app.world.notices.map((notice) => notice.ending)).toEqual(["parked", "merged"]);
    const authorized = (await historyOf(app, stream)).find((event) => event.body.type === "StreamAuthorized");
    expect(authorized).toMatchObject({ body: { head }, meta: { actor: { kind: "person", id: "ana" } } });
  });

  it("stays out when the commit that is named is not the one that the stream keeps", async () => {
    const app = await held();
    const trunkBefore = app.world.trunk;
    const another = CommitIdSchema.parse("e".repeat(40));

    expect(await tell(app, stream, { type: "AuthorizeStream", head: another })).toMatchObject({
      kind: "rejected",
      rejection: { reason: "another_commit" },
    });
    await runUntilIdle(app);
    expect(app.world.trunk).toBe(trunkBefore);
  });

  it("is not let in by being taken up again", async () => {
    const app = await held();
    const trunkBefore = app.world.trunk;
    expect(await tell(app, stream, { type: "ResumeStream" })).toMatchObject({
      kind: "rejected",
      rejection: { reason: "needs_authorization" },
    });
    await runUntilIdle(app);
    expect(app.world.trunk).toBe(trunkBefore);
  });
});

describe("a change with a file that cannot be named whole", () => {
  it("is held like the riskiest change: a file that is not named cannot be known to be safe", async () => {
    const app = testApplication({ policy: withReviewer });
    const endless = `${"deep/".repeat(100)}.env.production`;
    app.world.onChange = () => ({ paths: ["README.md", endless], lines: 2 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const assessed = (await historyOf(app, stream)).find((event) => event.body.type === "ChangeAssessed");
    expect(assessed?.body).toMatchObject({ tier: "T3", files: 2 });
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "needs_authorization" });
  });
});
