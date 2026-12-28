import {
  type EventInLogOfProject,
  findCauseSharedByLastFailures,
  ID_MAX_CHARS,
  MAX_GATE_DETAIL_CHARS,
  MAX_GATE_NAME_CHARS,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { isAnotherQueueStopStanding, isQueueStopStanding, QueueStopSchema } from "../queue-stop.ts";

const BARE = {
  id: "stop-1",
  organization: "acme",
  project: "shop",
  gate: "install",
  firstLines: "It ended with code 134.\nAborted",
  streams: ["sell-books", "sell-maps"],
  since: 5,
};

const isRead = (fields: Record<string, unknown>) => QueueStopSchema.safeParse({ ...BARE, ...fields }).success;

function failureOfGates(cursor: number, stream: string, gate: string, detail: string): EventInLogOfProject {
  return {
    cursor,
    event: {
      meta: { stream: StreamIdSchema.parse(stream) },
      body: { type: "GatesCouldNotRun", purpose: "step", gate, detail },
    },
  };
}

function causeOfTwoFailures(gate: string, detail: string) {
  const log = [failureOfGates(1, "sell-books", gate, detail), failureOfGates(2, "sell-maps", gate, detail)];
  return findCauseSharedByLastFailures(log, {
    afterCursor: 0,
    streamsLeftOut: new Set(),
    setupCommands: new Set(),
  });
}

describe("the record of a stop of the queue", () => {
  it("is whole with none of what happens to it later", () => {
    expect(QueueStopSchema.parse(BARE)).toStrictEqual(BARE);
  });

  it.each([
    ["when the last rehearsal ended without passing", { lastRehearsalNotPassedAt: 6 }],
    ["when the owner was told", { ownerToldAt: 7 }],
    ["when a notice of it was last not taken", { lastNoticeNotTakenAt: 7 }],
    ["the stream that boros asked of itself for it", { ownStream: "mend-the-install" }],
    [
      "when it ended, with the streams taken up again",
      { ended: { at: 9, cursor: 12, resumed: ["sell-maps"] } },
    ],
    ["when it ended, with no stream to take up again", { ended: { at: 9, cursor: 12, resumed: [] } }],
  ])("has room for each thing that happens to it later, alone: %s", (_what, later) => {
    expect(QueueStopSchema.parse({ ...BARE, ...later })).toStrictEqual({ ...BARE, ...later });
  });

  it("is refused without any of what is known when it is made", () => {
    for (const field of Object.keys(BARE))
      expect([field, isRead({ [field]: undefined })]).toEqual([field, false]);
  });

  it("names the two streams whose failures made it, no fewer and no more", () => {
    expect(isRead({ streams: ["sell-books"] })).toBe(false);
    expect(isRead({ streams: ["sell-books", "sell-maps", "sell-pens"] })).toBe(false);
  });

  it("says of its end when it was, after which event it was and which streams were taken up again", () => {
    expect(isRead({ ended: { at: 9, cursor: 12 } })).toBe(false);
    expect(isRead({ ended: { at: 9, resumed: ["sell-maps"] } })).toBe(false);
    expect(isRead({ ended: { cursor: 12, resumed: ["sell-maps"] } })).toBe(false);
  });

  it("holds an id, a name of a command and first lines up to their limits, and none past them", () => {
    expect(isRead({ id: "s".repeat(ID_MAX_CHARS) })).toBe(true);
    expect(isRead({ id: "s".repeat(ID_MAX_CHARS + 1) })).toBe(false);
    expect(isRead({ id: "" })).toBe(false);
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS) })).toBe(true);
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS + 1) })).toBe(false);
    expect(isRead({ firstLines: "x".repeat(MAX_GATE_DETAIL_CHARS) })).toBe(true);
    expect(isRead({ firstLines: "x".repeat(MAX_GATE_DETAIL_CHARS + 1) })).toBe(false);
  });

  it.each([
    [
      "the longest that a failure may say",
      "g".repeat(MAX_GATE_NAME_CHARS),
      "x".repeat(MAX_GATE_DETAIL_CHARS),
    ],
    ["a failure that said nothing", "install", ""],
  ])("holds the cause that the kernel tells of two failures as it is: %s", (_what, gate, detail) => {
    const cause = causeOfTwoFailures(gate, detail);
    expect(cause).toEqual({ gate, firstLines: detail, streams: ["sell-books", "sell-maps"] });
    expect(QueueStopSchema.parse({ ...BARE, ...cause })).toStrictEqual({ ...BARE, ...cause });
  });
});

describe("whether a stop of the queue stands", () => {
  const standing = QueueStopSchema.parse(BARE);
  const ended = QueueStopSchema.parse({ ...BARE, ended: { at: 9, cursor: 12, resumed: [] } });
  const other = QueueStopSchema.parse({ ...BARE, id: "stop-2" });

  it("is so until it ended", () => {
    expect([isQueueStopStanding(standing), isQueueStopStanding(ended)]).toEqual([true, false]);
  });

  it("is told of another stop than the one asked about, among those of its project", () => {
    expect(isAnotherQueueStopStanding(other, [ended, standing])).toBe(true);
    expect(isAnotherQueueStopStanding(other, [ended, other])).toBe(false);
    expect(isAnotherQueueStopStanding(other, [])).toBe(false);
  });
});
