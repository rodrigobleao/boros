import { type CommitId, InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { RunEnding } from "../agent/run-contract.ts";
import { positionsInEntryLine } from "../merge/entry-line.ts";
import { streamsOf } from "../service/front.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { handClock } from "../testing/clocks.ts";
import { APPROVED } from "../testing/endings.ts";
import {
  ChecksAnsweredByHand,
  entriesInOrder,
  first,
  second,
  workUntilForgeAskedAboutEach,
} from "../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { letWorkSettle, statusOf, until } from "../testing/requests.ts";

const HOLD_MS = 30 * MS_PER_MINUTE;
const model = "the-reader";
const policy = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "fake", model } },
});

function joinFirstClashOfFirst({ world }: TestApplication, head: () => CommitId): void {
  let isJoined = false;
  world.onIntegrate = (stream) => {
    if (stream !== first || isJoined) return undefined;
    isJoined = true;
    const files = { count: 1, paths: ["src/model.ts"] };
    return { kind: "joined", head: head(), from: head(), onto: world.trunk, files };
  };
}

async function readPositions(app: TestApplication) {
  return Object.fromEntries(
    await positionsInEntryLine(app, await streamsOf(app, PROJECT_CHECKED_ONCE_WHOLE)),
  );
}

async function workUntilSecondBeganDuringHold() {
  const clock = handClock();
  const checks = new ChecksAnsweredByHand();
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, policy, checks, clock });
  const { world } = app;
  joinFirstClashOfFirst(app, () => world.memory.headOf(first));
  const heldUntil = InstantSchema.parse(clock.now() + HOLD_MS);
  const review = Promise.withResolvers<RunEnding>();
  let reviewsAsked = 0;
  world.onSession = ({ purpose }) => {
    if (purpose !== "review") return undefined;
    reviewsAsked += 1;
    return reviewsAsked === 1
      ? { kind: "postponed", why: "out of quota", until: heldUntil, model }
      : review.promise;
  };
  const work = await workUntilForgeAskedAboutEach(app, checks, [first, second]);
  world.memory.repository.land("notes.txt", "from elsewhere\n");
  checks.answerQuestion(0);
  await until(async () => reviewsAsked === 1 && "hold" in (await statusOf(app, first)));
  checks.answerQuestion(1);
  await checks.untilAsked(3);
  const approve = () => review.resolve({ kind: "answered", answer: APPROVED });
  return { app, clock, checks, work, approve, countReviews: () => reviewsAsked };
}

describe("a stream whose review of the joined places waited for its runtime while the next one began to enter", () => {
  it("has its earlier turn back from when that review goes on, before it answers", async () => {
    const { app, clock, checks, work, approve, countReviews } = await workUntilSecondBeganDuringHold();
    expect((await statusOf(app, first)).status).toBe("reviewing");
    expect(await statusOf(app, second)).toMatchObject({ status: "reverifying", awaits: "checks" });
    expect(await readPositions(app)).toEqual({ [second]: { position: 1, streamsInLine: 1 } });

    clock.advance(HOLD_MS);
    await work.lookAgain();
    expect(countReviews()).toBe(2);
    expect((await statusOf(app, first)).status).toBe("reviewing");
    expect(await readPositions(app)).toEqual({
      [first]: { position: 1, streamsInLine: 2 },
      [second]: { position: 2, streamsInLine: 2 },
    });

    checks.answerQuestion(2);
    await letWorkSettle();
    expect((await statusOf(app, second)).status).toBe("integrating");
    expect(entriesInOrder(app)).toEqual([]);

    checks.passAllFromNowOn();
    approve();
    await work.working;
    expect(entriesInOrder(app)).toEqual([first, second]);
  });
});
