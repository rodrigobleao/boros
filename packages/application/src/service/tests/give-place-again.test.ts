import { describe, expect, it } from "vitest";
import { endSessionForItsPlace } from "../../places/give-place.ts";
import { testApplication } from "../../testing/fakes.ts";
import { fromOwner, statusOf, stream, tell } from "../../testing/requests.ts";
import { givePlace, runAtWork, typesOf, withStop } from "../../testing/sessions-at-work.ts";
import { BLOG } from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const THE_PLACE = "the place that the stream stream-1 gives";
const DOES_NOT_END = () => Promise.reject(new Error("The process does not end."));

describe("an order to give a place that is not taken", () => {
  it("ends nothing of a stream that already gives its place, when it is of another project", async () => {
    const { app, working } = await runAtWork();
    const other = fromOwner("of-another-project", BLOG.id);
    await givePlace(withStop(app, DOES_NOT_END));
    expect(await endSessionForItsPlace(app, other, stream)).toEqual({ kind: "refused" });
    expect(app.world.stopped).toEqual([]);
    await givePlace(app);
    await working;
  });
});

describe("an order to give a place of a stream that was told to stop", () => {
  it("is refused and ends nothing more", async () => {
    const { app, working } = await runAtWork();
    app.world.stop = DOES_NOT_END;
    await expect(tell(app, stream, cancel)).rejects.toThrow("The process does not end.");
    const tried: unknown[] = [];
    const watched = withStop(app, async (each) => void tried.push(each));
    expect(await givePlace(watched)).toMatchObject({
      kind: "rejected",
      rejection: { reason: "unexpected_command", status: "stopping" },
    });
    expect(tried).toEqual([]);
    void working;
  });
});

describe("a stop that fails while a place is given", () => {
  it("is told as a trouble and leaves the order standing, and asked again it ends the run and the trouble is over", async () => {
    const troubles = new RecordedTroubles();
    const { app, working, run, work } = await runAtWork(testApplication({ troubles }));
    const tried: unknown[] = [];
    const failing = withStop(app, (each) => {
      tried.push(each);
      return DOES_NOT_END();
    });
    expect(await givePlace(failing)).toMatchObject({ kind: "accepted" });

    expect(tried).toEqual(work);
    const why = "was told to end, and it could not be ended: The process does not end.";
    expect(troubles.lastToldOf(THE_PLACE)).toEqual([
      `To give a place to other work, the gates ${run.run.id}-setup of the stream stream-1 ${why}`,
      `To give a place to other work, the run ${run.run.id} of the stream stream-1 ${why}`,
    ]);
    expect(troubles.kindOfEachSubject.get(THE_PLACE)).toBe("ended");
    expect(await statusOf(app, stream)).toMatchObject({ status: "running", isToldToGivePlace: true });

    expect(await givePlace(app)).toEqual({ kind: "accepted", events: [] });
    expect(troubles.lastToldOf(THE_PLACE)).toEqual([]);
    await working;
    expect(app.world.stopped).toEqual(work);
    const types = await typesOf(app);
    expect(types.filter((type) => type === "StreamGivingPlace")).toHaveLength(1);
    expect(types.filter((type) => type === "PlaceGiven")).toHaveLength(1);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
