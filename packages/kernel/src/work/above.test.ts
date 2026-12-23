import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { approved, reviewing, told } from "../testing/telling.ts";
import { StreamEventSchema } from "./events.ts";
import { MAX_SUMMARY_CHARS } from "./plan.ts";

const START = "The change is T3, above the T2 that this request lets into the trunk by itself. ";
const END = " Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.";

/** What is left of the detail for what set the tier, between what says where the change stands and what may be done. */
const ROOM = MAX_SUMMARY_CHARS - START.length - END.length;

/** What is said of a path that sets the tier, after the path. */
const IS_SECRET = " is T3.";

/** The event that parks the stream of a change to one secret file whose path has this many characters. */
function parkedFor(pathChars: number) {
  const path = `.env.${"x".repeat(pathChars - ".env.".length)}`;
  const turn = told(TEST_POLICY, reviewing(TEST_POLICY, { paths: [path], lines: 1 }), approved);
  return { path, parked: turn.events.at(-1) };
}

describe("what a stream says when its change ended above what its request lets into the trunk", () => {
  it("says the tier, what the request lets in, what set the tier, and the two ways to let the change in", () => {
    const { path, parked } = parkedFor(20);
    expect(parked).toStrictEqual({
      type: "StreamParked",
      reason: "needs_authorization",
      detail: `${START}${path}${IS_SECRET}${END}`,
    });
  });

  it("says what set the tier whole when that fills the detail to the last character an event holds", () => {
    const { path, parked } = parkedFor(ROOM - IS_SECRET.length);
    expect(parked).toMatchObject({ detail: `${START}${path}${IS_SECRET}${END}` });
    expect(parked).toMatchObject({ detail: expect.stringMatching(new RegExp(`^.{${MAX_SUMMARY_CHARS}}$`)) });
    expect(StreamEventSchema.safeParse(parked).success).toBe(true);
  });

  it("cuts what set the tier, with a mark, when one character more would not fit in an event, and keeps the rest", () => {
    const { path, parked } = parkedFor(ROOM - IS_SECRET.length + 1);
    const cut = `${path}${IS_SECRET}`.slice(0, ROOM - "...".length);
    expect(parked).toMatchObject({ detail: `${START}${cut}...${END}` });
    expect(parked).toMatchObject({ detail: expect.stringMatching(new RegExp(`^.{${MAX_SUMMARY_CHARS}}$`)) });
    expect(StreamEventSchema.parse(parked)).toStrictEqual(parked);
  });

  it("can be read from a log whatever the path, also the longest that a change names", () => {
    const { parked } = parkedFor(400);
    expect(StreamEventSchema.safeParse(parked).success).toBe(true);
  });
});
