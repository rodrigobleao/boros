import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle, startReadyStreams } from "../service/run.ts";
import { applicationThatKeepsCommands, named, parksOf, waiting } from "../testing/after.ts";
import {
  ask,
  askOneStepAfter,
  bodiesOf,
  carryingAtMost,
  firstPart,
  firstTwoSteps,
  secondPart,
  shop,
  streamsIn,
} from "../testing/divided.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { oneStep, plan, statusOf, tell } from "../testing/requests.ts";

const again = StreamIdSchema.parse("asked-again");
const beside = StreamIdSchema.parse("waits-beside-it");
const cancel = { type: "CancelStream", why: "The setup was broken." } as const;

function dividingApplication() {
  const kept = applicationThatKeepsCommands();
  return { ...kept, app: { ...kept.app, policy: carryingAtMost(1) } };
}

const askInParts = (app: TestApplication, more: object = {}) =>
  ask(app, shop, { steps: firstTwoSteps, ...more });
const askAgain = (app: TestApplication, replaces: StreamId, more: object = {}) =>
  ask(app, again, { steps: oneStep, replaces, ...more });

const namePutInPlaceOf = (replaced: StreamId) => ({ type: "AfterReplaced", replaced, replacement: again });

describe("a request that would close a circle through a stream that was divided", () => {
  it.each([
    { which: "the one divided", after: [shop] },
    { which: "its last part", after: [secondPart] },
    { which: "its first part", after: [firstPart] },
  ])(
    "is refused with the name it gave when it comes after $which, whose first part waits on the one replaced",
    async ({ after }) => {
      const { app, store } = dividingApplication();
      await plan(app, named, oneStep);
      await askInParts(app, { after: [named] });
      await tell(app, named, cancel);
      const before = [...store.allEvents()];

      expect(await askAgain(app, named, { after })).toStrictEqual({
        kind: "cycle_refused",
        name: after[0],
        replaced: named,
      });
      expect(store.allEvents()).toStrictEqual(before);
    },
  );

  it("is refused when it replaces the last part and comes after the one divided", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await tell(app, secondPart, cancel);
    expect(await askAgain(app, secondPart, { after: [shop] })).toStrictEqual({
      kind: "cycle_refused",
      name: shop,
      replaced: secondPart,
    });
  });

  it("is refused through a stream that waits on the one divided", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await askOneStepAfter(app, waiting, [shop]);
    await tell(app, firstPart, cancel);
    expect(await askAgain(app, firstPart, { after: [waiting] })).toStrictEqual({
      kind: "cycle_refused",
      name: waiting,
      replaced: firstPart,
    });
  });

  it("is taken after the one divided when no part waits on the one replaced any more", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await plan(app, named, oneStep);
    await tell(app, named, cancel);
    expect((await askAgain(app, named, { after: [shop] })).kind).toBe("accepted");
    await runUntilIdle(app);
    expect((await statusOf(app, again)).status).toBe("merged");
  });

  it("is refused as not cancelled when it replaces the one divided itself", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    expect(await askAgain(app, shop)).toStrictEqual({ kind: "replaced_not_cancelled", name: shop });
  });
});

describe("a request that replaces a cancelled part", () => {
  it("has whoever named the one divided, or its last part, wait on the new one in place of the last part", async () => {
    const { app, commands } = dividingApplication();
    await askInParts(app);
    await askOneStepAfter(app, waiting, [shop]);
    await askOneStepAfter(app, beside, [secondPart]);
    await tell(app, secondPart, cancel);
    await startReadyStreams(app);
    expect(await parksOf(app, waiting)).toMatchObject([{ cameAfter: secondPart }]);
    commands.length = 0;

    expect((await askAgain(app, secondPart)).kind).toBe("accepted");
    expect(commands.map(({ stream, type }) => `${type} ${stream}`)).toEqual([
      `PlanStream ${again}`,
      `ReplaceAfter ${waiting}`,
      `ReplaceAfter ${beside}`,
    ]);
    expect((await bodiesOf(app, waiting)).at(-1)).toStrictEqual(namePutInPlaceOf(shop));
    expect((await bodiesOf(app, beside)).at(-1)).toStrictEqual(namePutInPlaceOf(secondPart));
    await runUntilIdle(app);
    for (const id of [firstPart, again, waiting, beside])
      expect((await statusOf(app, id)).status).toBe("merged");
  });

  it("moves the part after it, and leaves whoever named the one divided on the last part", async () => {
    const { app } = dividingApplication();
    await askInParts(app);
    await askOneStepAfter(app, waiting, [shop]);
    await tell(app, firstPart, cancel);

    await askAgain(app, firstPart);
    expect((await bodiesOf(app, secondPart)).at(-1)).toStrictEqual(namePutInPlaceOf(firstPart));
    expect((await bodiesOf(app, waiting)).map(({ type }) => type)).toEqual(["StreamPlanned"]);
    await runUntilIdle(app);
    for (const id of [again, secondPart, waiting]) expect((await statusOf(app, id)).status).toBe("merged");
  });
});

describe("a request that replaces a stream and is divided itself", () => {
  it("says which one in its own first event, and none of its parts does", async () => {
    const { app } = dividingApplication();
    await plan(app, named, oneStep);
    await tell(app, named, cancel);

    expect((await askInParts(app, { replaces: named })).kind).toBe("accepted");
    expect((await bodiesOf(app, shop))[0]).toMatchObject({ type: "StreamPlanned", replaces: named });
    for (const part of [firstPart, secondPart]) {
      const [opening] = await bodiesOf(app, part);
      expect(opening).toMatchObject({ type: "StreamPlanned", part: { original: shop } });
      expect(opening).not.toHaveProperty("replaces");
    }
  });

  it("has whoever waited on the one replaced wait on its last part", async () => {
    const app = testApplication({ policy: carryingAtMost(1) });
    await plan(app, named, oneStep);
    await askOneStepAfter(app, waiting, [named]);
    await tell(app, named, cancel);

    expect((await askInParts(app, { replaces: named })).kind).toBe("accepted");
    expect(await streamsIn(app)).toEqual([named, waiting, shop, firstPart, secondPart]);
    expect((await bodiesOf(app, waiting)).at(-1)).toStrictEqual({
      type: "AfterReplaced",
      replaced: named,
      replacement: shop,
    });
    await tell(app, secondPart, cancel);
    await startReadyStreams(app);
    expect(await parksOf(app, waiting)).toMatchObject([{ cameAfter: secondPart }]);
  });
});
