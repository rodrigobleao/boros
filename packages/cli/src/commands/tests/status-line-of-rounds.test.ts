import { ProjectConfigSchema } from "@boros/application";
import {
  books,
  breakTrunk,
  directoryOf,
  maps,
  oneStep,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
  partsOfShopInOrder,
  plan,
  policyWith,
  prices,
  sayUrgency,
  sequentialIds,
  serveShopInOrder,
  shopWhoseTrunkBreaks,
  tell,
  tellOneJobWaitsBehindRunning,
  testApplication,
  twoSteps,
  workAfter,
  workOnRequests,
} from "@boros/application/testing";
import { MS_PER_SECOND, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { overview, submit } from "../commands.ts";

const LOOK_MS = 15 * MS_PER_SECOND;
const AT_FORGE = "waiting for the checks at the remote of its whole change";
const NONE_AHEAD = "waiting to be sent to the checks at the remote, no round ahead of it";
const ONE_AHEAD = "waiting to be sent to the checks at the remote, 1 round ahead of it";
const TWO_AHEAD = "waiting to be sent to the checks at the remote, 2 rounds ahead of it";
const TRUNK_REFUSED = "waiting for the trunk, which the check verify refuses by itself";

const [first, second, third, urgent] = [
  StreamIdSchema.parse("first"),
  StreamIdSchema.parse("second"),
  StreamIdSchema.parse("third"),
  StreamIdSchema.parse("urgent"),
];

async function whereEachIs(app: Parameters<typeof overview>[0]): Promise<string[]> {
  return (await overview(app)).map((line) => line.split("  ").slice(0, 2).join("  "));
}

async function serveWithJobWaitingOf(
  stream: StreamId,
  parts = partsOfShopInOrder(),
  app = testApplication(parts),
) {
  const shop = serveShopInOrder(parts, app);
  shop.checks.jobsOf.set(stream, "job_waits");
  await shop.ask(stream);
  return shop;
}

describe("boros status, of the rounds of remote checks that wait in boros to be sent", () => {
  it("says how many are ahead of each, an urgent one that was asked last before all, and of one that was sent what it says today", async () => {
    const shop = await serveWithJobWaitingOf(first);
    await shop.ask(second, third, urgent);
    await sayUrgency(shop.app, urgent, true);
    expect(await whereEachIs(shop.app)).toEqual([
      `first  ${AT_FORGE}`,
      `second  ${ONE_AHEAD}`,
      `third  ${TWO_AHEAD}`,
      `urgent  ${NONE_AHEAD}`,
    ]);

    shop.checks.jobsOf.set(first, "no_job_waits").set(urgent, "job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(await whereEachIs(shop.app)).toEqual([
      `first  ${AT_FORGE}`,
      `second  ${NONE_AHEAD}`,
      `third  ${ONE_AHEAD}`,
      `urgent  ${AT_FORGE}`,
    ]);
  });

  it("says the same when no boros works, and asks the forge nothing", async () => {
    const parts = partsOfShopInOrder();
    const shop = await serveWithJobWaitingOf(first, parts);
    await shop.ask(second, third);
    const lines = await overview(shop.app);
    const [asked, judged] = [parts.checks.askedForJobs.length, parts.checks.judged.length];
    parts.clock.advance(LOOK_MS * 100);
    const notWorking = testApplication({ ...parts, ids: sequentialIds("next") });
    expect(await overview(notWorking)).toEqual(lines);
    expect(await whereEachIs(notWorking)).toEqual([
      `first  ${AT_FORGE}`,
      `second  ${NONE_AHEAD}`,
      `third  ${ONE_AHEAD}`,
    ]);
    expect([parts.checks.askedForJobs.length, parts.checks.judged.length]).toEqual([asked, judged]);
  });

  it("says of a round of a step at which step and attempt it is, in one line with that of a whole change", async () => {
    const parts = partsOfShopInOrder({ project: PROJECT_CHECKED_ONCE_WHOLE });
    await (await serveWithJobWaitingOf(first, parts)).ask(second);
    const everyStep = { ...parts, project: PROJECT_CHECKED_AFTER_EVERY_STEP };
    const app = testApplication({ ...everyStep, ids: sequentialIds("next") });
    const shop = serveShopInOrder(everyStep, app);
    await plan(app, third, twoSteps);
    await shop.lookAgain();
    expect(await whereEachIs(app)).toEqual([
      `first  ${AT_FORGE}`,
      `second  ${NONE_AHEAD}`,
      `third  ${ONE_AHEAD}, step 1 of 2, attempt 1`,
    ]);

    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    await shop.letTimePass(LOOK_MS);
    expect(await whereEachIs(app)).toEqual([
      `first  ${AT_FORGE}`,
      `second  ${AT_FORGE}`,
      "third  verifying, step 1 of 2, attempt 1",
    ]);
  });

  it("says of a stream entering the trunk its place in the line to the trunk, and does not count it ahead of the others", async () => {
    const shop = await serveWithJobWaitingOf(first);
    await shop.ask(second, third);
    shop.world.memory.repository.land("notes.txt", "from elsewhere\n");
    shop.checks.answerLastRoundOf(first);
    await shop.lookAgain();
    expect(await whereEachIs(shop.app)).toEqual([
      "first  reverifying, 1 of 1 in the line to the trunk",
      `second  ${NONE_AHEAD}`,
      `third  ${ONE_AHEAD}`,
    ]);
  });

  it("counts one fewer ahead of the ones behind a stream that was cancelled while it waited", async () => {
    const shop = await serveWithJobWaitingOf(first);
    await shop.ask(second, third, urgent);
    await tell(shop.app, second, { type: "CancelStream", why: "Dropped." });
    expect(await whereEachIs(shop.app)).toEqual([
      `first  ${AT_FORGE}`,
      "second  parked: cancelled. Dropped.",
      `third  ${NONE_AHEAD}`,
      `urgent  ${ONE_AHEAD}`,
    ]);
  });

  it("says of a stream that waits for a refused trunk that it does, and does not count it ahead of the others", async () => {
    const policy = policyWith({ gates: { rerunsOnFailure: 0, sendChecksInOrder: true } });
    const parts = shopWhoseTrunkBreaks({ policy });
    const app = testApplication(parts);
    breakTrunk(parts.world);
    await workOnRequests(app, books);
    parts.checks.onJobs = tellOneJobWaitsBehindRunning;
    await workOnRequests(app, maps, prices, third);
    await workAfter({ app, clock: parts.clock }, LOOK_MS);
    expect((await whereEachIs(app)).slice(1)).toEqual([
      `maps  ${TRUNK_REFUSED}`,
      `prices  ${NONE_AHEAD}`,
      `third  ${ONE_AHEAD}`,
    ]);
  });

  it("counts in each project the rounds of its own line", async () => {
    const parts = partsOfShopInOrder();
    const site = ProjectConfigSchema.parse({ ...parts.project, id: "site" });
    const app = { ...testApplication(parts), projects: directoryOf(parts.project, site) };
    const [post, page, photo] = ["post", "page", "photo"].map((name) => StreamIdSchema.parse(name));
    if (!post || !page || !photo) throw new Error("A stream of the site has no name.");
    parts.checks.jobsOf.set(post, "job_waits");
    const shop = await serveWithJobWaitingOf(first, parts, app);
    for (const stream of [post, page, photo])
      await submit(app, site, { stream, intent: "Show the shop", steps: oneStep });
    await shop.ask(second, third);
    expect(await whereEachIs(app)).toEqual([
      `first  ${AT_FORGE}`,
      `second  ${NONE_AHEAD}`,
      `third  ${ONE_AHEAD}`,
      `post  ${AT_FORGE}`,
      `page  ${NONE_AHEAD}`,
      `photo  ${ONE_AHEAD}`,
    ]);
  });

  it("says what it says today when the policy does not order the rounds, though the log does not say that one was sent", async () => {
    const parts = partsOfShopInOrder({ policy: policyWith() });
    const shop = await serveWithJobWaitingOf(first, parts);
    await shop.ask(second);
    const spent = "(1 session, 1.1k tokens, $0.01, 0s)  $0.01 spent, forecast $50.00";
    expect(await overview(shop.app)).toEqual([
      `first  ${AT_FORGE}  ${spent}`,
      `second  ${AT_FORGE}  ${spent}`,
    ]);
  });
});
