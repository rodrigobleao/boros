import { ID_MAX_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_STREAMS_NAMED_BY_DRAIN, WhatIsOrderedSchema } from "../order-to-hold-back.ts";

const isRead = (ordered: unknown) => WhatIsOrderedSchema.safeParse(ordered).success;
const drainNamingAsMany = (count: number) => ({
  kind: "drain",
  streams: Array.from({ length: count }, (_, index) => `stream-${index}`),
});

describe("what an order says", () => {
  it.each([
    { kind: "pause" },
    { kind: "drain", streams: [] },
    { kind: "drain", streams: ["sell-maps", "sell-books"] },
  ])("is a pause, or a drain with the streams it names, none or some: %j", (ordered) => {
    expect(WhatIsOrderedSchema.parse(ordered)).toStrictEqual(ordered);
  });

  it.each([
    { kind: "halt" },
    {},
    { kind: "drain" },
    { kind: "drain", streams: "sell-books" },
    { kind: "drain", streams: ["sell books"] },
    { kind: "drain", streams: ["s".repeat(ID_MAX_CHARS + 1)] },
  ])("is nothing else: %j", (ordered) => {
    expect(isRead(ordered)).toBe(false);
  });

  it("names streams up to a limit, and none past it", () => {
    expect(isRead(drainNamingAsMany(MAX_STREAMS_NAMED_BY_DRAIN - 1))).toBe(true);
    expect(isRead(drainNamingAsMany(MAX_STREAMS_NAMED_BY_DRAIN))).toBe(true);
    expect(isRead(drainNamingAsMany(MAX_STREAMS_NAMED_BY_DRAIN + 1))).toBe(false);
  });
});
