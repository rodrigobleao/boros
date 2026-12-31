import { listStandingQueueStops, summaryOf, type WaitingForOwner } from "@boros/application";
import { stopQueue, testApplication } from "@boros/application/testing";
import { InstantSchema, ProjectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { COMMIT } from "../../testing/stored-events.ts";
import { summaryLines } from "../summary.ts";
import { listLinesOfOtherWaits, listLinesOfStoppedQueues } from "../waiting-for-owner.ts";
import { describeStoppedQueueForStatus } from "../why-queue-stopped.ts";

const since = InstantSchema.parse(1_700_000_000_000);
const SINCE = "since 2023-11-14T22:13:20.000Z";
const project = ProjectIdSchema.parse("shop");
const books = StreamIdSchema.parse("books");
const ofStop: WaitingForOwner = { kind: "queue_stopped", key: "stop-of-shop", since };

const lineOf = (waiting: WaitingForOwner) => listLinesOfOtherWaits([{ project, waiting: [waiting] }]);

describe("the line of a thing that waits for the owner", () => {
  it("of a change that needs an authorization names its stream, its commit and the command that lets it in", () => {
    expect(lineOf({ kind: "authorization", key: "k", since, stream: books, commit: COMMIT })).toEqual([
      `waiting for you: the change of the stream books at 0123456789, above what its request lets in, ${SINCE}: let it in with boros authorize books, or drop it with boros cancel books`,
    ]);
  });

  it("of a parked stream says why it is parked and how to take it up again", () => {
    expect(lineOf({ kind: "parked", key: "k", since, stream: books, reason: "conflict" })).toEqual([
      `waiting for you: the stream books, parked as conflict ${SINCE}: take it up again with boros resume books, or drop it with boros cancel books`,
    ]);
  });

  it("of a stream parked behind one that was cancelled says to ask for that one again", () => {
    expect(lineOf({ kind: "parked", key: "k", since, stream: books, reason: "after_ended" })).toEqual([
      `waiting for you: the stream books, parked as after_ended ${SINCE}: the stream that it comes after was cancelled or cannot be read: ask for that one again with replaces, or drop this one with boros cancel books`,
    ]);
  });

  it("of an issue says where its question is read and answered, without what commands a terminal", () => {
    const told = `waiting for you: the issue #7 of the project shop, which needs a decision ${SINCE}: read the question with boros issues 7, and answer it in the issue`;
    expect(lineOf({ kind: "decision", key: "k", since, issue: { number: 7 } })).toEqual([told]);
    const page = "https://example.com/7\u001b[2J";
    expect(lineOf({ kind: "decision", key: "k", since, issue: { number: 7, page } })).toEqual([
      `${told} at https://example.com/7`,
    ]);
  });

  it("of a refused version names its commit and where it is said why", () => {
    expect(lineOf({ kind: "update_refused", key: "k", since, commit: COMMIT })).toEqual([
      `waiting for you: the commit 0123456789 of the project shop, a new version of boros that was refused ${SINCE}: boros summary says why, and a newer commit of the trunk is tried by itself`,
    ]);
  });

  it("of a stopped queue is the one that says which command stopped it, once and only while it waits", async () => {
    const app = testApplication({});
    await stopQueue(app);
    const stops = await listStandingQueueStops(app);
    expect(lineOf(ofStop)).toEqual([]);
    expect(listLinesOfStoppedQueues([{ project, waiting: [ofStop] }], stops)).toEqual(
      stops.map(describeStoppedQueueForStatus),
    );
    expect(stops).toHaveLength(1);
    expect(listLinesOfStoppedQueues([{ project, waiting: [] }], stops)).toEqual([]);
    const another: WaitingForOwner = { kind: "update_refused", key: "stop-of-shop", since, commit: COMMIT };
    expect(listLinesOfStoppedQueues([{ project, waiting: [another] }], stops)).toEqual([]);
  });
});

describe("what waits for the owner, in the summary of one project", () => {
  const linesOfSummary = (waitingForOwner: WaitingForOwner[]) =>
    summaryLines(summaryOf([], since, since, [], [], [], [], waitingForOwner)).slice(1, 8);

  it("is its first section, with each kind on a line that names no project, in the order that it is given", () => {
    expect(
      linesOfSummary([
        ofStop,
        { kind: "update_refused", key: "k", since, commit: COMMIT },
        { kind: "authorization", key: "k", since, stream: books, commit: COMMIT },
        { kind: "parked", key: "k", since, stream: books, reason: "conflict" },
        { kind: "decision", key: "k", since, issue: { number: 7, page: "https://example.com/7" } },
      ]),
    ).toEqual([
      "waiting for you:",
      `  the queue of the project, stopped ${SINCE}: boros status says which command could not run, and boros goes on by itself once the trunk passes a rehearsal`,
      `  the commit 0123456789, a new version of boros that was refused ${SINCE}: boros summary says why when --days reaches back to then, and a newer commit of the trunk is tried by itself`,
      `  the change of the stream books at 0123456789, above what its request lets in, ${SINCE}: let it in with boros authorize books, or drop it with boros cancel books`,
      `  the stream books, parked as conflict ${SINCE}: take it up again with boros resume books, or drop it with boros cancel books`,
      `  the issue #7, which needs a decision ${SINCE}: read the question with boros issues 7, and answer it in the issue at https://example.com/7`,
      "signals: none",
    ]);
  });

  it("is one line when nothing waits", () => {
    expect(linesOfSummary([]).slice(0, 2)).toEqual(["waiting for you: nothing", "signals: none"]);
  });
});
