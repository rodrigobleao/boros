import { PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { logOf } from "../../log/log.ts";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { askStreamAfter, parksOf } from "../../testing/after.ts";
import { type HandClock, handClock } from "../../testing/clocks.ts";
import {
  NO_REPLAN_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";
import { parkOrResumeStreamsNamingOthers } from "../after.ts";

const root = StreamIdSchema.parse("orders-table");
const otherRoot = StreamIdSchema.parse("orders-money");
const first = StreamIdSchema.parse("orders-page");
const second = StreamIdSchema.parse("orders-filter");
const third = StreamIdSchema.parse("orders-export");
const CHAIN = [first, second, third];
const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;

const parkedNaming = (detail: string, cameAfter: StreamId, chainRoot?: StreamId) => ({
  type: "StreamParked" as const,
  reason: "after_ended" as const,
  detail,
  cameAfter,
  ...(chainRoot === undefined ? {} : { chainRoot }),
});

const wordsBefore = {
  first: "The stream orders-table, which this one was to come after, was cancelled.",
  second: "The stream orders-page, which this one was to come after, is parked.",
  third: "The stream orders-filter, which this one was to come after, is parked.",
};

const ENDINGS_OF_THE_ROOT = [
  {
    how: "was parked for a reason of its own",
    end: async (app: TestApplication) => {
      app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    },
    reason: "attempts_exhausted",
    words: "is parked",
  },
  {
    how: "was cancelled",
    end: (app: TestApplication) => tell(app, root, cancel),
    reason: "cancelled",
    words: "was cancelled",
  },
  {
    how: "ended above what its request lets in",
    end: async (app: TestApplication) => {
      app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    },
    reason: "needs_authorization",
    words: "ended above the tier that its request lets into the trunk",
  },
  {
    how: "has a log that cannot be read",
    end: (app: TestApplication) => spoil(app.store, root),
    reason: undefined,
    words: "has a log that cannot be read",
  },
];

async function askChainBehind(app: TestApplication, names: StreamId[]): Promise<void> {
  for (const name of names) await plan(app, name, oneStep);
  await askStreamAfter(app, first, names);
  await askStreamAfter(app, second, [first]);
  await askStreamAfter(app, third, [second]);
}

async function parkRootAsEffectFailed(app: TestApplication, clock: HandClock): Promise<void> {
  app.world.onRun = () => {
    throw new Error("The registry did not answer.");
  };
  await runPastPauses(app, clock);
  expect(await statusOf(app, root)).toMatchObject({ status: "parked", reason: "effect_failed" });
}

const historiesOfChain = (app: TestApplication) => Promise.all(CHAIN.map((id) => historyOf(app, id)));

async function passOverOnly(app: TestApplication, id: StreamId): Promise<void> {
  const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };
  await app.store.transaction(async (tx) => {
    await parkOrResumeStreamsNamingOthers(app, tx, [{ id, origin, ...(await logOf(tx, id)) }]);
  });
}

describe("a line of streams, each after the one before, behind one that ended for a reason of its own", () => {
  it.each(ENDINGS_OF_THE_ROOT)(
    "names that one in each park when it $how, as data only where it is not the next",
    async ({ end, reason, words }) => {
      const app = testApplication({ policy: NO_REPLAN_POLICY, clock: handClock() });
      await askChainBehind(app, [root]);
      await end(app);

      await runUntilIdle(app);

      const state = await statusOf(app, root).catch(() => undefined);
      expect(state?.status === "parked" ? state.reason : undefined).toBe(reason);
      expect(await parksOf(app, first)).toStrictEqual([
        parkedNaming(`The stream orders-table, which this one was to come after, ${words}.`, root),
      ]);
      expect(await parksOf(app, second)).toStrictEqual([
        parkedNaming(
          `The stream orders-page, which this one was to come after, is parked. The first of its chain, the stream orders-table, ${words}.`,
          first,
          root,
        ),
      ]);
      expect(await parksOf(app, third)).toStrictEqual([
        parkedNaming(
          `The stream orders-filter, which this one was to come after, is parked. The first of its chain, the stream orders-table, ${words}.`,
          second,
          root,
        ),
      ]);
    },
  );

  it("names that one in each park when something it needed failed and the policy has boros take it up no more", async () => {
    const clock = handClock();
    const policy = PolicySchema.parse({ ...NO_REPLAN_POLICY, revisit: { times: 0 } });
    const app = testApplication({ policy, clock });
    await askChainBehind(app, [root]);

    await parkRootAsEffectFailed(app, clock);

    expect(await parksOf(app, first)).toMatchObject([{ cameAfter: root }]);
    expect(await parksOf(app, second)).toMatchObject([{ cameAfter: first, chainRoot: root }]);
    expect(await parksOf(app, third)).toMatchObject([{ cameAfter: second, chainRoot: root }]);
  });

  it("names one that its owner cancelled on top of such a park, and not the one behind it", async () => {
    const app = testApplication({ clock: handClock() });
    await askChainBehind(app, [root]);
    await tell(app, root, cancel);
    await startReadyStreams(app);
    await tell(app, first, cancel);

    await startReadyStreams(app);

    expect((await parksOf(app, second)).slice(1)).toStrictEqual([
      parkedNaming("The stream orders-page, which this one was to come after, was cancelled.", first),
    ]);
    expect((await parksOf(app, third)).slice(1)).toStrictEqual([
      parkedNaming(
        "The stream orders-filter, which this one was to come after, is parked. The first of its chain, the stream orders-page, was cancelled.",
        second,
        first,
      ),
    ]);
    const settled = await historiesOfChain(app);
    await startReadyStreams(app);
    expect(await historiesOfChain(app)).toStrictEqual(settled);
  });

  it("records nothing when the same one ends in another way", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY, clock: handClock() });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await askChainBehind(app, [root]);
    await runUntilIdle(app);
    const settled = await historiesOfChain(app);

    await tell(app, root, cancel);
    await runUntilIdle(app);

    expect(await statusOf(app, root)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await historiesOfChain(app)).toStrictEqual(settled);
  });
});

describe("a line of streams, the first of which waits on two that are parked", () => {
  it("names the other in each park, in one pass, once the one that was named is resumed", async () => {
    const app = testApplication({ clock: handClock() });
    await askChainBehind(app, [root, otherRoot]);
    await tell(app, root, cancel);
    await tell(app, otherRoot, cancel);
    await startReadyStreams(app);
    expect(await parksOf(app, first)).toMatchObject([{ cameAfter: root }]);
    for (const id of [second, third]) expect(await parksOf(app, id)).toMatchObject([{ chainRoot: root }]);

    await tell(app, root, resume);
    expect(await startReadyStreams(app)).toBe(1);

    expect((await parksOf(app, first)).slice(1)).toStrictEqual([
      parkedNaming("The stream orders-money, which this one was to come after, was cancelled.", otherRoot),
    ]);
    expect((await parksOf(app, second)).slice(1)).toStrictEqual([
      parkedNaming(
        "The stream orders-page, which this one was to come after, is parked. The first of its chain, the stream orders-money, was cancelled.",
        first,
        otherRoot,
      ),
    ]);
    expect((await parksOf(app, third)).slice(1)).toStrictEqual([
      parkedNaming(
        "The stream orders-filter, which this one was to come after, is parked. The first of its chain, the stream orders-money, was cancelled.",
        second,
        otherRoot,
      ),
    ]);
    const settled = await historiesOfChain(app);
    expect(await startReadyStreams(app)).toBe(0);
    expect(await historiesOfChain(app)).toStrictEqual(settled);
  });
});

describe("a line of streams whose parks were written before a park named the first of its chain", () => {
  it("names it in one pass wherever it is not the next, and also for a stream asked after them", async () => {
    const app = testApplication({ clock: handClock() });
    const fourth = StreamIdSchema.parse("orders-mail");
    await askChainBehind(app, [root]);
    await tell(app, root, cancel);
    await spoil(app.store, first, parkedNaming(wordsBefore.first, root));
    await spoil(app.store, second, parkedNaming(wordsBefore.second, first));
    await spoil(app.store, third, parkedNaming(wordsBefore.third, second));
    await askStreamAfter(app, fourth, [third]);

    await startReadyStreams(app);

    const behindRoot = " The first of its chain, the stream orders-table, was cancelled.";
    expect(await parksOf(app, first)).toStrictEqual([parkedNaming(wordsBefore.first, root)]);
    expect(await parksOf(app, second)).toStrictEqual([
      parkedNaming(wordsBefore.second, first),
      parkedNaming(`${wordsBefore.second}${behindRoot}`, first, root),
    ]);
    expect(await parksOf(app, third)).toStrictEqual([
      parkedNaming(wordsBefore.third, second),
      parkedNaming(`${wordsBefore.third}${behindRoot}`, second, root),
    ]);
    expect(await parksOf(app, fourth)).toStrictEqual([
      parkedNaming(
        `The stream orders-export, which this one was to come after, is parked.${behindRoot}`,
        third,
        root,
      ),
    ]);
    const settled = await historiesOfChain(app);
    await startReadyStreams(app);
    expect(await historiesOfChain(app)).toStrictEqual(settled);
  });

  it("is followed through every one of them when only the last of the line is looked at", async () => {
    const app = testApplication({ clock: handClock() });
    await askChainBehind(app, [root]);
    await tell(app, root, cancel);
    await spoil(app.store, first, parkedNaming(wordsBefore.first, root));
    await spoil(app.store, second, parkedNaming(wordsBefore.second, first));

    await passOverOnly(app, third);

    expect(await parksOf(app, third)).toMatchObject([{ cameAfter: second, chainRoot: root }]);
  });
});

describe("a stream after one whose park leads to no stream that ended", () => {
  it("names the next alone when the one behind the next is on its way again", async () => {
    const app = testApplication({ clock: handClock() });
    await askChainBehind(app, [root]);
    await spoil(app.store, first, parkedNaming(wordsBefore.first, root));

    await passOverOnly(app, second);

    expect(await parksOf(app, second)).toStrictEqual([parkedNaming(wordsBefore.second, first)]);
  });

  it("names the next alone when the policy has boros take the one behind the next up again", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    await askChainBehind(app, [root]);
    await parkRootAsEffectFailed(app, clock);
    await spoil(app.store, first, parkedNaming(wordsBefore.first, root));

    await passOverOnly(app, second);

    expect(await parksOf(app, second)).toStrictEqual([parkedNaming(wordsBefore.second, first)]);
  });

  it("names the next alone when the park of the next names no stream", async () => {
    const app = testApplication({ clock: handClock() });
    await askChainBehind(app, [root]);
    await spoil(app.store, first, {
      type: "StreamParked",
      reason: "after_ended",
      detail: "It was to come after another.",
    });

    await passOverOnly(app, second);

    expect(await parksOf(app, second)).toStrictEqual([parkedNaming(wordsBefore.second, first)]);
  });
});
