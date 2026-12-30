import type { CommitId } from "@boros/kernel";
import { choices, plan, policy, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { lastFindings } from "../../log/history.ts";
import type { Application, StoredEvent } from "../../ports.ts";
import { FakeWorld, TEST_PROJECT } from "../../testing/fakes.ts";
import { historyOfBodies } from "../../testing/stored.ts";
import { readChangeSinceApproval } from "../change-since-approval.ts";

type Review = Readonly<{
  head: CommitId;
  upToReview: readonly StoredEvent[];
  compared: CommitId | undefined;
  isToldFindings: boolean;
  verdict: "ReviewPassed" | "ReviewRejected" | undefined;
}>;

function workspacesThatKnowEveryCommit(): Pick<Application, "workspaces"> {
  const world = new FakeWorld();
  world.compareWithApprovedChange = async () => ({ kind: "same" });
  return { workspaces: world };
}

function verdictOfReviewAt(history: readonly StoredEvent[], place: number): Review["verdict"] {
  for (const { body } of history.slice(place + 1)) {
    if (body.type === "ChangeAssessed") return undefined;
    if (body.type === "ReviewPassed" || body.type === "ReviewRejected") return body.type;
  }
  return undefined;
}

async function listReviewsOf(history: readonly StoredEvent[]): Promise<Review[]> {
  const reviews: Review[] = [];
  for (const [place, { body }] of history.entries()) {
    if (body.type !== "ChangeAssessed" || body.reviewer === undefined) continue;
    const upToReview = history.slice(0, place + 1);
    const since = await readChangeSinceApproval(
      workspacesThatKnowEveryCommit(),
      TEST_PROJECT,
      upToReview,
      body.head,
    );
    reviews.push({
      head: body.head,
      upToReview,
      compared: since?.approved,
      isToldFindings: lastFindings(upToReview).length > 0,
      verdict: verdictOfReviewAt(history, place),
    });
  }
  return reviews;
}

const reviewsOfALife = fc.tuple(plan, policy, choices).map(([steps, limits, picks]) => {
  const reviewingAll = { ...limits, review: { ...limits.review, fromTier: "T0" as const } };
  const bodies = walk(steps, reviewingAll, picks, true).flatMap(({ events }) => events);
  return historyOfBodies(
    "stream-1",
    bodies.map((body, index) => [index + 1, body]),
  );
});

function reviewThatThisOneRestsOn(reviews: readonly Review[], review: Review): Review | undefined {
  const earlier = reviews.slice(0, reviews.indexOf(review));
  return review.compared === undefined
    ? earlier.findLast(({ verdict }) => verdict === "ReviewRejected")
    : earlier.findLast(({ head, verdict }) => head === review.compared && verdict === "ReviewPassed");
}

describe("the commit that a review is told a review approved", () => {
  it("is there only when the last verdict since the last plan is an approval, and is the one assessed right before it", async () => {
    let told = 0;
    let notTold = 0;
    await fc.assert(
      fc.asyncProperty(reviewsOfALife, async (history) => {
        for (const { upToReview, compared } of await listReviewsOf(history)) {
          const planned = upToReview.findLastIndex(({ body }) => body.type === "StreamReplanned");
          const sincePlan = upToReview.slice(planned + 1);
          const verdict = sincePlan.findLastIndex(
            ({ body }) => body.type === "ReviewPassed" || body.type === "ReviewRejected",
          );
          const isApproval = sincePlan[verdict]?.body.type === "ReviewPassed";
          const read = sincePlan
            .slice(0, Math.max(verdict, 0))
            .flatMap(({ body }) => (body.type === "ChangeAssessed" ? [body.head] : []));
          expect(compared).toBe(isApproval ? read.at(-1) : undefined);
          if (isApproval) told += 1;
          else notTold += 1;
        }
      }),
      { numRuns: 300 },
    );
    expect(told).toBeGreaterThan(0);
    expect(notTold).toBeGreaterThan(0);
  });

  it("leads back, review by review, to a reading of the whole change", async () => {
    let longest = 0;
    await fc.assert(
      fc.asyncProperty(reviewsOfALife, async (history) => {
        const reviews = await listReviewsOf(history);
        for (const review of reviews) {
          let read: Review = review;
          let steps = 0;
          while (read.compared !== undefined || read.isToldFindings) {
            const before = reviewThatThisOneRestsOn(reviews, read);
            if (before === undefined) throw new Error(`No earlier review read what ${read.head} rests on.`);
            read = before;
            steps += 1;
          }
          longest = Math.max(longest, steps);
        }
      }),
      { numRuns: 300 },
    );
    expect(longest).toBeGreaterThan(1);
  });
});
