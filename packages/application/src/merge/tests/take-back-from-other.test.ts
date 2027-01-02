import type { StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { dispatch } from "../../service/dispatch.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  keepByHand,
  keepKnown,
  knownByHand,
  leaveNoticeBeforeWorkOf,
  noteIntegrationsThatFail,
  noteTakingsBack,
  readKnown,
} from "../../testing/batches-kept.ts";
import { handClock } from "../../testing/clocks.ts";
import { first, second, third } from "../../testing/entry-line.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { letEnterTogether } from "../../testing/projects.ts";
import { oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { BLOG, ofBlog, planInBlog, withBlogBesideShop } from "../../testing/stopped-queues.ts";

async function leaveStreamsOfTwoProjectsReady() {
  const clock = handClock();
  const app = withBlogBesideShop(testApplication({ clock, policy: letEnterTogether(3) }));
  const ordered = noteIntegrationsThatFail(app);
  for (const id of [first, second]) await plan(app, id, oneStep);
  await planInBlog(app);
  await runUntilIdle(app);
  const takenBack: StreamId[] = [];
  app.world.takeBackToOwnCommits = async (_, stream) => {
    takenBack.push(stream);
    return app.world.memory.headOf(stream);
  };
  return { app, clock, ordered, takenBack };
}

async function isNoticeWaiting({ store }: TestApplication): Promise<boolean> {
  const pending = await store.transaction((tx) => tx.pendingEffects());
  return pending.some(({ effect }) => effect.kind === "Announce");
}

describe("a stream whose branch is kept as put on another", () => {
  it.each([
    {
      where: "stands in the batch",
      batch: { standing: [first, second] },
      expected: [],
      left: [second, third],
    },
    {
      where: "no longer stands in it, and is then put there again",
      batch: { standing: [first] },
      expected: [second],
      left: [third, second],
    },
    {
      where: "stood in one that another left",
      batch: { stage: "closed", standing: [third, second] },
      expected: [second],
      left: [third],
    },
    {
      where: "was no part of one that has all entered",
      batch: { stage: "entering", standing: [third] },
      expected: [second],
      left: [third],
    },
  ] as const)(
    "is taken back before its notice, and only then struck, unless it $where: $expected",
    async ({ batch, expected, left }) => {
      const { app, takenBack } = await leaveStreamsOfTwoProjectsReady();
      await keepByHand(app, { ...batch, putOnAnother: [second, third] });
      await leaveNoticeBeforeWorkOf(app, second);
      await runUntilIdle(app);
      expect(await isNoticeWaiting(app)).toBe(false);
      expect(takenBack).toEqual(expected);
      expect((await readKnown(app))?.batch.putOnAnother).toEqual(left);
    },
  );

  it("is not taken back before a part of its integration, which puts it where it must be by itself", async () => {
    const { app, clock, ordered, takenBack } = await leaveStreamsOfTwoProjectsReady();
    const batch = { putOnAnother: [first] };
    await keepByHand(app, batch);
    const before = ordered.length;
    clock.advance(60 * 60_000);
    await runUntilIdle(app);
    expect(ordered.slice(before)).toContain(first);
    expect(takenBack).toEqual([]);
    expect(await readKnown(app)).toEqual(knownByHand(batch));
  });

  it("is taken back by the batch of its own project, though another project has streams in the line", async () => {
    const { app, takenBack } = await leaveStreamsOfTwoProjectsReady();
    await keepByHand(app, { standing: [first, second], putOnAnother: [ofBlog] });
    await keepByHand(app, { standing: [ofBlog], putOnAnother: [ofBlog] }, BLOG);
    await leaveNoticeBeforeWorkOf(app, ofBlog, BLOG);
    await runUntilIdle(app);
    expect(await isNoticeWaiting(app)).toBe(false);
    expect(takenBack).toEqual([]);
  });

  it("undoes the batch it stood in, so it stands nowhere once it is taken up again", async () => {
    const { app, clock, ordered, takenBack } = await leaveStreamsOfTwoProjectsReady();
    const batch = { standing: [first, second], left: [third], putOnAnother: [second, third], nextMayHave: 3 };
    await keepByHand(app, { ...batch, stage: "closed", alone: [first, second] });
    await tell(app, second, { type: "CancelStream" });
    await runUntilIdle(app);
    expect(takenBack).toEqual([second]);
    expect(await readKnown(app)).toEqual(
      knownByHand({ putOnAnother: [third], alone: [first], nextMayHave: 3 }),
    );

    clock.advance(60 * 60_000);
    await tell(app, second, { type: "ResumeStream" });
    const before = ordered.length;
    await runUntilIdle(app);
    expect(ordered.slice(before)).toContain(first);
    expect(ordered.slice(before)).not.toContain(second);
  });

  it("undoes the batch it stood in with one that left the line, though its own work is in the line still", async () => {
    const { app, takenBack } = await leaveStreamsOfTwoProjectsReady();
    await keepByHand(app, { stage: "closed", standing: [third, second], putOnAnother: [second, third] });
    await leaveNoticeBeforeWorkOf(app, second);
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    for (const each of pending.filter(({ effect }) => effect.kind === "Announce")) await dispatch(app, each);
    expect(takenBack).toEqual([second]);
    expect(await readKnown(app)).toEqual(knownByHand({ putOnAnother: [third] }));
  });

  async function announceOneThatEntered(others: readonly StreamId[]) {
    const clock = handClock();
    const app = testApplication({ clock });
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, second)).status).toBe("merged");
    noteIntegrationsThatFail(app);
    for (const id of others) await plan(app, id, oneStep);
    await runUntilIdle(app);
    const takenBack = noteTakingsBack(app);
    const entered = { stage: "entering", standing: [third, second], putOnAnother: [second] } as const;
    await keepByHand(app, entered);
    await leaveNoticeBeforeWorkOf(app, second);
    await runUntilIdle(app);
    expect(await isNoticeWaiting(app)).toBe(false);
    expect(await readKnown(app)).toEqual(knownByHand(entered));
    return takenBack;
  }

  it("leaves alone one that entered with the last of its batch, when nobody is left in the line", async () => {
    expect(await announceOneThatEntered([])).toEqual([]);
  });

  it("leaves alone one that entered with the last of its batch, when another is next in the line", async () => {
    expect(await announceOneThatEntered([first])).toEqual([]);
  });

  it("stays in the record, and keeps its notice waiting, while it could not be taken back", async () => {
    const { app } = await leaveStreamsOfTwoProjectsReady();
    app.world.takeBackToOwnCommits = async () => {
      throw new Error("The folder is in use.");
    };
    await keepByHand(app, { putOnAnother: [second] });
    await leaveNoticeBeforeWorkOf(app, second);
    await runUntilIdle(app);
    expect(await isNoticeWaiting(app)).toBe(true);
    expect((await readKnown(app))?.batch.putOnAnother).toEqual([second]);
  });

  it("leaves a record that can no longer be read as it is, and its work goes on", async () => {
    const { app } = await leaveStreamsOfTwoProjectsReady();
    app.world.takeBackToOwnCommits = async (_, stream) => {
      await keepKnown(app, { ...knownByHand({ putOnAnother: [second] }), nextMayHave: 0 });
      return app.world.memory.headOf(stream);
    };
    await keepByHand(app, { putOnAnother: [second] });
    await leaveNoticeBeforeWorkOf(app, second);
    await runUntilIdle(app);
    expect(await isNoticeWaiting(app)).toBe(false);
    expect(await readKnown(app)).toBeUndefined();
  });
});
