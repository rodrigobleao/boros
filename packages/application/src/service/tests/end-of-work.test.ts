import { describe, expect, it } from "vitest";
import { Closing, passOverWaitGivenUp } from "../../agent/closing.ts";
import { waitForEver } from "../../testing/closing-boros.ts";
import { letWorkSettle } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { letWorkUnderWayEndAfter, TROUBLE_SUBJECT_OF_THE_WORK } from "../end-of-work.ts";
import type { Passes } from "../run.ts";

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

  it.each([
    ["as boros closes when nothing failed", () => Promise.resolve(), "closing"],
    ["failed when work under way failed", () => Promise.reject(new Error("The store is gone.")), "failed"],
  ])("is a pass that ends %s, and never well", async (_how, endWork, expected) => {
    const { closing, troubles } = workThatCloses();
    const heard: string[] = [];
    const passes: Passes = {
      began: () => heard.push("began"),
      ended: (end) => heard.push(end),
      idle: () => heard.push("idle"),
    };

    await letWorkUnderWayEndAfter({ closing, troubles }, passes, async () => {
      closing.keepWorkUntilItEnds(closing.waitUntilClosing(waitForEver).catch(endWork));
    });

    expect(heard).toEqual(["began", expected]);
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
    expect(troubles.kindOfEachSubject.get(TROUBLE_SUBJECT_OF_THE_WORK)).toBe("lasting");
  });
});
