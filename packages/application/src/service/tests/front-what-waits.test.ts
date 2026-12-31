import { CommitIdSchema, InstantSchema, MS_PER_DAY, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { listWhatWaitsForOwner } from "../../notifications/waiting-for-owner.ts";
import type { StoredEvent } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { LookSchema } from "../../reports/look.ts";
import { WorkSummarySchema } from "../../reports/summary.ts";
import { handClock } from "../../testing/clocks.ts";
import { storeWithTransactions } from "../../testing/divided.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { projectWhoseIssuesAreRead } from "../../testing/readings-of-issues.ts";
import { historyOf, oneStep, plan, tell } from "../../testing/requests.ts";
import { endStopOfQueue, stopQueue } from "../../testing/stopped-queues.ts";
import { historyOfBodies, lookAt, parked, planned } from "../../testing/stored.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { spoil } from "../../testing/unreadable.ts";
import { summaryOver } from "../front.ts";
import { runUntilIdle } from "../run.ts";

const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const ran = CommitIdSchema.parse("a".repeat(40));
const tried = CommitIdSchema.parse("b".repeat(40));
const at = (ms: number) => InstantSchema.parse(ms);
const PRINTED = "words that a gate or an agent printed";

const stoppedLongAgo = (name: string, park: object = parked(PRINTED)) =>
  historyOfBodies(name, [
    [10, planned()],
    [20, park],
  ]);

async function applicationThirtyDaysLater(histories: readonly StoredEvent[][], project = TEST_PROJECT) {
  const store = new MemoryStore();
  await store.transaction((tx) => tx.append(histories.flat()));
  return testApplication({ store, project, clock: handClock(30 * MS_PER_DAY) });
}

const waitOf = (stream: string) => ({
  kind: "parked",
  key: `event-${stream}-2`,
  since: 20,
  stream,
  reason: "attempts_exhausted",
});

describe("what waits for the owner, in the summary of a project", () => {
  it("holds a stream that has waited longer than the days of the summary, and not once it stopped waiting", async () => {
    const app = await applicationThirtyDaysLater([stoppedLongAgo("books"), stoppedLongAgo("maps")]);
    const first = await summaryOver(app, TEST_PROJECT, 1);
    expect(first.stopped).toEqual([]);
    expect(first.waitingForOwner).toEqual([waitOf("books"), waitOf("maps")]);

    await tell(app, books, { type: "CancelStream" });
    expect((await summaryOver(app, TEST_PROJECT, 1)).waitingForOwner).toEqual([waitOf("maps")]);
  });

  it("leaves out a stream that the policy of this boros still takes up again", async () => {
    const app = await applicationThirtyDaysLater([stoppedLongAgo("books", parked(PRINTED, "effect_failed"))]);
    expect((await summaryOver(app, TEST_PROJECT, 1)).waitingForOwner).toEqual([]);
    const policy = { ...TEST_POLICY, revisit: { ...TEST_POLICY.revisit, times: 0 } };
    expect((await summaryOver({ ...app, policy }, TEST_PROJECT, 1)).waitingForOwner).toEqual([
      { ...waitOf("books"), reason: "effect_failed" },
    ]);
  });

  it("holds each other kind by fields, as the one list of what waits gives them, with no word that was printed", async () => {
    const project = ProjectConfigSchema.parse({ ...projectWhoseIssuesAreRead(), selfUpdate: true });
    const app = await applicationThirtyDaysLater([stoppedLongAgo("books")], project);
    const answer = { kind: "needs_decision", question: PRINTED, choices: ["A", "B"], wouldChoose: "A" };
    const page = "https://github.com/acme/shop/issues/7";
    const look = LookSchema.parse({
      ...lookAt("look-1", 40, NO_USAGE),
      issues: {
        kind: "read",
        round: "issues-1",
        commit: ran,
        issues: [{ number: 7, title: PRINTED, page, changedAt: 30, digest: "digest-1", answer }],
      },
    });
    await stopQueue(app, project, { firstLines: PRINTED });
    await app.store.transaction(async (tx) => {
      await tx.recordLook(look);
      await tx.recordInstallation({
        kind: "updateRefused",
        running: ran,
        tried,
        stage: "doctor",
        said: PRINTED,
        at: at(50),
      });
    });

    const { waitingForOwner } = await summaryOver(app, project, 1);
    expect(waitingForOwner).toEqual([
      { kind: "queue_stopped", key: "stop-of-shop", since: 5 },
      { kind: "update_refused", key: tried, since: 50, commit: tried },
      waitOf("books"),
      { kind: "decision", key: "digest-1", since: 40, issue: { number: 7, page } },
    ]);
    expect(JSON.stringify(waitingForOwner)).not.toContain(PRINTED);
    expect(waitingForOwner).toEqual(
      await app.store.transaction((tx) =>
        listWhatWaitsForOwner(tx, project, { streams: [books], policy: app.policy }),
      ),
    );

    await endStopOfQueue(app, project);
    const later = await summaryOver(app, project, 1);
    expect(later.waitingForOwner.map(({ kind }) => kind)).toEqual(["update_refused", "parked", "decision"]);
  });

  it("holds a change that needs an authorization by its stream and its commit, until it is let in", async () => {
    const policy = { ...TEST_POLICY, risk: { ...TEST_POLICY.risk, autonomy: "T0" as const } };
    const clock = handClock(5_000);
    const app = testApplication({ policy, clock });
    await plan(app, books, oneStep);
    await runUntilIdle(app);
    const park = (await historyOf(app, books)).findLast(({ body }) => body.type === "StreamParked");
    const ended = await summaryOver(app, TEST_PROJECT, 1);
    clock.advance(30 * MS_PER_DAY);

    const later = await summaryOver(app, TEST_PROJECT, 1);
    expect(later.aboveAutonomy).toEqual([]);
    expect(later.waitingForOwner).toEqual([
      {
        kind: "authorization",
        key: park?.meta.id,
        since: 5_000,
        stream: books,
        commit: ended.aboveAutonomy[0]?.head,
      },
    ]);

    await tell(app, books, { type: "AuthorizeStream" });
    expect((await summaryOver(app, TEST_PROJECT, 1)).waitingForOwner).toEqual([]);
  });

  it("reads each stream once, also one that another names", async () => {
    const behind = { ...parked(PRINTED, "after_ended"), cameAfter: "books" };
    const app = await applicationThirtyDaysLater([
      stoppedLongAgo("books", parked(PRINTED, "cancelled")),
      stoppedLongAgo("maps", behind),
    ]);
    const read: string[] = [];
    const store = storeWithTransactions(app.store, (tx) => ({
      ...tx,
      eventsOf: (stream) => {
        read.push(stream);
        return tx.eventsOf(stream);
      },
    }));
    const { waitingForOwner } = await summaryOver({ ...app, store }, TEST_PROJECT, 1);
    expect(waitingForOwner).toEqual([{ ...waitOf("maps"), reason: "after_ended" }]);
    expect(read).toEqual(["books", "maps"]);
  });

  it("judges a stream by the log that was read, also one that cannot be read whole, and tells of that trouble", async () => {
    const behind = { ...parked(PRINTED, "after_ended"), cameAfter: "books" };
    const troubles = new RecordedTroubles();
    const kept = await applicationThirtyDaysLater([stoppedLongAgo("books"), stoppedLongAgo("maps", behind)]);
    await spoil(kept.store, books);
    const app = { ...kept, troubles };
    const { waitingForOwner } = await summaryOver(app, TEST_PROJECT, 1);
    expect(waitingForOwner).toEqual([{ ...waitOf("maps"), reason: "after_ended" }]);
    expect(troubles.told).toMatchObject([{ about: "the log of the stream books" }]);
  });
});

describe("a summary that is read back", () => {
  const written = {
    window: { since: 1, until: 2 },
    merged: [],
    stopped: [],
    aboveAutonomy: [],
    assumptions: [],
    checksThatChangedTheirMind: [],
    consumed: { usage: NO_USAGE, sessions: 0 },
  };

  it("has nothing that waits when it was written before what waits was told", () => {
    expect(WorkSummarySchema.parse(written).waitingForOwner).toEqual([]);
  });

  it("keeps every field of each kind of thing that waits", () => {
    const wait = { key: "one-wait", since: 20 };
    const waitingForOwner = [
      { ...wait, kind: "authorization", stream: books, commit: tried },
      { ...wait, kind: "parked", stream: maps, reason: "conflict" },
      { ...wait, kind: "decision", issue: { number: 7, page: "https://forge.test/7" } },
      { ...wait, kind: "decision", issue: { number: 8 } },
      { ...wait, kind: "update_refused", commit: tried },
      { ...wait, kind: "queue_stopped" },
    ];
    expect(WorkSummarySchema.parse({ ...written, waitingForOwner }).waitingForOwner).toStrictEqual(
      waitingForOwner,
    );
  });
});
