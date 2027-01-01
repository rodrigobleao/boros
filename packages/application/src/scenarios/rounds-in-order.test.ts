import { MS_PER_MINUTE, MS_PER_SECOND, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ROUND_LOOK_INTERVAL_MS } from "../sending/line-of-rounds.ts";
import { dispatch } from "../service/dispatch.ts";
import { PROJECT_CHECKED_AFTER_EVERY_STEP } from "../testing/checked-projects.ts";
import { first, further, kindsInLogOf, second, third } from "../testing/entry-line.ts";
import { TEST_POLICY } from "../testing/fakes.ts";
import { historyOf, statusOf, tell } from "../testing/requests.ts";
import { giveCommand, lastRoundAskedBy, roundsAskedBy, streamsWaiting } from "../testing/rounds-asked.ts";
import {
  countRoundsSentBy,
  openWithFirstAtForge,
  partsOfShopInOrder,
  serveShopInOrder,
} from "../testing/rounds-in-line.ts";
import { sendingsRecordedIn } from "../testing/rounds-recorded.ts";
import { sayUrgency } from "../testing/urgency.ts";

const LOOK_MS = 15 * MS_PER_SECOND;
const UNORDERED = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });

type Shop = Awaited<ReturnType<typeof openWithFirstAtForge>>;

async function pendingRoundOf({ app }: Shop, stream: typeof first) {
  const { id } = await lastRoundAskedBy(app, stream);
  const pending = (await app.store.transaction((tx) => tx.pendingEffects())).find((each) => each.id === id);
  if (pending === undefined) throw new Error(`The round ${id} is not pending.`);
  return pending;
}

describe("a round of a step or of a whole change, when the policy orders the rounds", () => {
  it("waits while a job of one that was sent waits, and leaves alone at the look after none does", async () => {
    const shop = await openWithFirstAtForge();
    await shop.letTimePass(60 * MS_PER_MINUTE);
    expect(shop.sent()).toEqual([first]);

    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS - 1);
    expect(shop.sent()).toEqual([first]);
    await shop.letTimePass(1);
    expect(shop.sent()).toEqual([first, second]);
    expect(shop.checks.judged).toHaveLength(2);
  });

  it("waits until the jobs of the one just sent are listed, and then until none of them waits", async () => {
    const shop = await openWithFirstAtForge();
    shop.checks.jobsOf.set(first, "no_job_waits").set(second, "not_listed");
    await shop.letTimePass(LOOK_MS);
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, second]);
    shop.checks.jobsOf.set(second, "job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, second]);
    shop.checks.jobsOf.set(second, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, second, third]);
  });

  it("waits three minutes and no longer for jobs that are never listed", async () => {
    const shop = await openWithFirstAtForge();
    await shop.letTimePass(60 * MS_PER_MINUTE);
    shop.checks.jobsOf.set(first, "no_job_waits").set(second, "not_listed");
    await shop.letTimePass(LOOK_MS);
    for (let ms = LOOK_MS; ms < 3 * MS_PER_MINUTE; ms += LOOK_MS) {
      await shop.letTimePass(LOOK_MS);
      expect(shop.sent()).toEqual([first, second]);
    }
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, second, third]);
  });

  it("asks the forge only when it is first, about each round that was sent, the newest first and no more once one holds it back", async () => {
    const shop = await openWithFirstAtForge();
    shop.checks.jobsOf.set(first, "no_job_waits").set(second, "no_job_waits");
    await shop.ask(further);
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, second]);
    shop.checks.jobsOf.set(second, "job_waits");
    const asked = shop.checks.askedForJobs.length;
    await shop.letTimePass(LOOK_MS);
    expect(shop.checks.streamsAskedForJobs().slice(asked)).toEqual([second]);
    shop.checks.jobsOf.set(second, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(shop.checks.streamsAskedForJobs().slice(asked)).toEqual([second, second, first]);
    expect(shop.sent()).toEqual([first, second, third]);
  });

  it("is of an urgent stream first, though that one was asked last", async () => {
    const shop = await openWithFirstAtForge();
    await sayUrgency(shop.app, third, true);
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, third]);
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, third, second]);
  });

  it("writes nothing while it waits, asks the remote nothing, spends no try, holds no place and keeps nothing under way", async () => {
    const shop = await openWithFirstAtForge();
    const { app, clock } = shop;
    const before = await historyOf(app, second);
    expect(before.at(-1)?.body.type).toBe("ChecksAwaited");
    const { onTrunk } = shop.world;
    let timesPutOnTrunk = 0;
    shop.world.onTrunk = async (...asked) => {
      timesPutOnTrunk += 1;
      return onTrunk(...asked);
    };
    await shop.letTimePass(60 * MS_PER_MINUTE);
    const pending = await pendingRoundOf(shop, second);
    expect(pending.retryAt).toBe(clock.now() + LOOK_MS);
    await dispatch(app, pending);
    expect(await historyOf(app, second)).toStrictEqual(before);
    expect(await app.store.transaction((tx) => tx.countEffectFailure(pending.id))).toBe(1);
    expect(timesPutOnTrunk).toBe(0);

    await shop.ask(further);
    expect(await kindsInLogOf(app, further)).toContain("ChecksAwaited");
    expect(await streamsWaiting(app)).toEqual([second, third, further]);
  });

  it("is looked at again fifteen seconds after each look", () => {
    expect(ROUND_LOOK_INTERVAL_MS).toBe(LOOK_MS);
  });

  it("goes on top of the trunk as it is when it is sent, and the forge is asked to judge only then", async () => {
    const shop = await openWithFirstAtForge();
    const { repository } = shop.world.memory;
    await shop.letTimePass(60 * MS_PER_MINUTE);
    expect(shop.checks.judged).toHaveLength(1);
    repository.land("notes.txt", "from elsewhere\n");
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    const [, sent] = shop.checks.judged;
    if (sent === undefined) throw new Error("The second round was not judged.");
    expect(repository.filesOf(sent).get("notes.txt")).toBe("from elsewhere\n");
    expect(sendingsRecordedIn(await historyOf(shop.app, second))).toMatchObject([{ commit: sent }]);
    expect((await historyOf(shop.app, second)).at(-1)?.meta.occurredAt).toBe(shop.clock.now());
  });

  it("is answered at once when the remote already passed its files, whoever waits", async () => {
    const shop = serveShopInOrder(partsOfShopInOrder({ project: PROJECT_CHECKED_AFTER_EVERY_STEP }));
    shop.checks.jobsOf.set(second, "job_waits");
    await shop.ask(first, second, third);
    expect(shop.sent()).toEqual([first, second]);
    shop.checks.answerLastRoundOf(first);
    await shop.lookAgain();
    expect((await statusOf(shop.app, first)).status).toBe("merged");
    expect(await countRoundsSentBy(shop.app, first)).toBe(1);
    expect(shop.sent()).toEqual([first, second]);
  });
});

describe("the round of a stream entering the trunk, when the policy orders the rounds", () => {
  it("is sent at once though a job waits and others stand in the line, and asks the forge nothing", async () => {
    const shop = await openWithFirstAtForge();
    shop.checks.jobsOf.set(first, "no_job_waits").set(second, "job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, second]);
    const asked = shop.checks.askedForJobs.length;
    shop.world.memory.repository.land("notes.txt", "from elsewhere\n");
    shop.checks.answerLastRoundOf(first);
    await shop.lookAgain();
    expect(shop.sent()).toEqual([first, second, first]);
    expect(sendingsRecordedIn(await historyOf(shop.app, first)).map(({ purpose }) => purpose)).toEqual([
      "change",
      "integration",
    ]);
    expect(shop.checks.askedForJobs).toHaveLength(asked);
  });
});

describe("a stream that stops waiting for its round while the round waits to be sent", () => {
  it("leaves the line at once when it is cancelled, and taken up again is in it as a new round", async () => {
    const shop = await openWithFirstAtForge();
    const old = await lastRoundAskedBy(shop.app, second);
    await tell(shop.app, second, { type: "CancelStream" });
    expect(await streamsWaiting(shop.app)).toEqual([third]);
    await tell(shop.app, second, { type: "ResumeStream" });
    await shop.lookAgain();
    expect(await streamsWaiting(shop.app)).toEqual([third, second]);
    expect((await lastRoundAskedBy(shop.app, second)).id).not.toBe(old.id);

    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    await shop.letTimePass(LOOK_MS);
    expect(shop.sent()).toEqual([first, third, second]);
    const [sent, ...others] = sendingsRecordedIn(await historyOf(shop.app, second));
    expect(others).toEqual([]);
    expect(sent?.round).toBe((await lastRoundAskedBy(shop.app, second)).id);
  });

  it("has its old effect end at the next look, with nothing sent, asked or written", async () => {
    const shop = await openWithFirstAtForge();
    await giveCommand(shop.app, second, { type: "CancelStream" });
    const before = await historyOf(shop.app, second);
    expect(await roundsAskedBy(shop.app, second)).toHaveLength(1);
    const { opened } = shop.world;
    const openedBefore = opened.length;
    await shop.letTimePass(LOOK_MS);
    expect(await roundsAskedBy(shop.app, second)).toEqual([]);
    expect(await historyOf(shop.app, second)).toStrictEqual(before);
    expect(shop.sent()).toEqual([first]);
    expect(opened).toHaveLength(openedBefore);
  });
});

describe("a round that was sent, when the policy orders the rounds", () => {
  it("goes on in the next boros though a job of another waits, which it does not ask about", async () => {
    const parts = partsOfShopInOrder();
    const shop = await openWithFirstAtForge(parts);
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    shop.checks.jobsOf.set(first, "job_waits").set(second, "job_waits");
    const judged = [...parts.checks.judged];
    const next = serveShopInOrder(parts);
    await next.lookAgain();
    expect(parts.checks.judged).toEqual([...judged, ...judged]);
    expect(next.sent()).toEqual([first, second, first, second]);
    expect(await countRoundsSentBy(next.app, second)).toBe(1);
  });

  it("goes out at its next try after an offer that failed, though a job of another waits", async () => {
    const parts = partsOfShopInOrder();
    const { offer } = parts.world;
    let offersOfSecond = 0;
    parts.world.offer = async (project, stream, commit) => {
      if (stream === second && ++offersOfSecond === 1) throw new Error("The remote is away.");
      return offer(project, stream, commit);
    };
    const shop = await openWithFirstAtForge(parts);
    shop.checks.jobsOf.set(first, "no_job_waits");
    await shop.letTimePass(LOOK_MS);
    expect(offersOfSecond).toBe(1);
    shop.checks.jobsOf.set(first, "job_waits");
    await shop.letTimePass(MS_PER_MINUTE);
    expect(shop.sent()).toEqual([first, second]);
    expect(await countRoundsSentBy(shop.app, second)).toBe(1);
  });
});

describe("the rounds, when the policy does not order them", () => {
  const openUnordered = async () => {
    const shop = serveShopInOrder(partsOfShopInOrder({ policy: UNORDERED }));
    shop.checks.jobsOf.set(first, "job_waits");
    await shop.ask(first, second, third);
    return shop;
  };

  it("are all sent as soon as they are asked, and the forge is not asked what waits", async () => {
    const shop = await openUnordered();
    expect(shop.sent()).toEqual([first, second, third]);
    expect(shop.checks.askedForJobs).toEqual([]);
    for (const stream of [first, second, third])
      expect(await kindsInLogOf(shop.app, stream)).not.toContain("ChecksSent");
  });

  it("send the new one of a stream that was taken up again while the old one is still at the forge, as before", async () => {
    const shop = await openUnordered();
    await tell(shop.app, first, { type: "CancelStream" });
    await tell(shop.app, first, { type: "ResumeStream" });
    await shop.lookAgain();
    expect(shop.sent()).toEqual([first, second, third, first]);
    expect((await statusOf(shop.app, first)).status).toBe("checking");
    shop.checks.answerLastRoundOf(first);
    await shop.lookAgain();
    expect(shop.sent()).toEqual([first, second, third, first]);
    expect((await statusOf(shop.app, first)).status).toBe("merged");
  });
});

describe("the rounds that a log of before leaves pending when the key is turned on", () => {
  it("stand in the line though they are at the forge already, and leave one after another", async () => {
    const parts = partsOfShopInOrder({ policy: UNORDERED });
    const before = serveShopInOrder(parts);
    parts.checks.jobsOf.set(first, "job_waits");
    await before.ask(first, second, third);
    expect(before.sent()).toEqual([first, second, third]);
    expect(parts.checks.askedForJobs).toEqual([]);
    expect(await kindsInLogOf(before.app, first)).not.toContain("ChecksSent");

    parts.world.log.splice(0);
    const next = serveShopInOrder({ ...parts, policy: partsOfShopInOrder().policy });
    await next.lookAgain();
    expect(next.sent()).toEqual([first]);
    await next.letTimePass(LOOK_MS);
    expect(next.sent()).toEqual([first]);
    parts.checks.jobsOf.set(first, "no_job_waits");
    await next.letTimePass(LOOK_MS);
    await next.letTimePass(LOOK_MS);
    expect(next.sent()).toEqual([first, second, third]);
  });
});
