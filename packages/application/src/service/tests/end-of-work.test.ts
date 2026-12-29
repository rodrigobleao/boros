import { describe, expect, it } from "vitest";
import { Closing, passOverWaitGivenUp } from "../../agent/closing.ts";
import { waitForEver } from "../../testing/closing-boros.ts";
import { letWorkSettle } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { letWorkUnderWayEndAfter, TROUBLE_SUBJECT_OF_THE_WORK } from "../end-of-work.ts";

function workThatCloses() {
  return { closing: new Closing(), troubles: new RecordedTroubles() };
}

describe("the end of the work", () => {
  it("gives up the waits that are left when the work has no more rounds, though nobody closed it", async () => {
    const { closing, troubles } = workThatCloses();

    await letWorkUnderWayEndAfter({ closing, troubles }, undefined, async () => {
      closing.keepWorkUntilItEnds(closing.waitUntilClosing(waitForEver).catch(passOverWaitGivenUp));
    });

    expect(closing.hasBegun()).toBe(true);
  });

  it("says nothing of the work when nothing failed, so what was told of it before stays told", async () => {
    const { closing, troubles } = workThatCloses();

    await letWorkUnderWayEndAfter({ closing, troubles }, undefined, async () => {});

    expect(troubles.told).toEqual([]);
  });

  it("tells what failed as it closed, and not again what had failed before", async () => {
    const { closing, troubles } = workThatCloses();

    await letWorkUnderWayEndAfter({ closing, troubles }, undefined, async () => {
      closing.keepWorkUntilItEnds(Promise.reject(new Error("The store was busy.")));
      await letWorkSettle();
      const failWhenClosed = () => Promise.reject(new Error("The store is gone."));
      closing.keepWorkUntilItEnds(closing.waitUntilClosing(waitForEver).catch(failWhenClosed));
    });

    expect(troubles.told).toEqual([{ about: TROUBLE_SUBJECT_OF_THE_WORK, wrong: ["The store is gone."] }]);
  });
});
