import { describe, expect, it } from "vitest";
import { fitted, SHARE_PERCENT } from "./evidence-room.ts";

/** A fact that takes so many characters of the text, with the mark before it and the end of its line. */
const costing = (chars: number, letter = "x") => letter.repeat(chars - 3);

/** A kind with so many facts of ten characters each, and its hundredths of the room. */
const kind = (facts: number, percent: number, letter = "x") => ({
  facts: Array.from({ length: facts }, () => costing(10, letter)),
  percent,
});

const kept = (kinds: Parameters<typeof fitted>[0], room: number) =>
  fitted(kinds, room).map((facts) => facts.length);

describe("the room of what boros measured, shared among its kinds of fact", () => {
  it("gives the most to what tells the most, and all of it", () => {
    expect(SHARE_PERCENT).toEqual({
      parked: 15,
      gates: 22,
      reviews: 22,
      rescued: 5,
      long: 8,
      repeated: 8,
      own: 6,
      numbers: 6,
      assumed: 8,
    });
    expect(Object.values(SHARE_PERCENT).reduce((sum, percent) => sum + percent, 0)).toBe(100);
  });

  it("holds each kind to its share while every kind has more to tell than fits", () => {
    expect(kept([kind(20, 30), kind(20, 50), kind(20, 20)], 100)).toEqual([3, 5, 2]);
  });

  it("gives the facts of each kind from its first one on, in its order, and the kinds in theirs", () => {
    const first = { facts: ["a", "b", "c"], percent: 50 };
    const second = { facts: ["d", "e", "f"], percent: 50 };
    expect(fitted([first, second], 16)).toEqual([
      ["a", "b"],
      ["d", "e"],
    ]);
  });

  it("leaves what a kind did not use of its share to the kinds after it", () => {
    expect(kept([kind(2, 50), kind(20, 50)], 100)).toEqual([2, 8]);
    expect(kept([kind(20, 25), kind(0, 25), kind(20, 25), kind(0, 25)], 100)).toEqual([5, 0, 5, 0]);
  });

  it("gives what the last kinds left to the kinds again, in their order, so no room is wasted", () => {
    expect(kept([kind(20, 50), kind(2, 50)], 100)).toEqual([8, 2]);
    expect(kept([kind(20, 20), kind(20, 20), kind(1, 60)], 100)).toEqual([7, 2, 1]);
  });

  it("takes a fact that fills what is left to the last character, and not one that is a character longer", () => {
    const exact = { facts: [costing(10), costing(10), costing(10)], percent: 100 };
    const over = { facts: [costing(10), costing(10), costing(11)], percent: 100 };
    expect(kept([exact], 30)).toEqual([3]);
    expect(kept([over], 30)).toEqual([2]);
    expect(kept([exact], 29)).toEqual([2]);
  });

  it("stops a kind at its first fact that does not fit: a shorter one after it would not be the next to tell", () => {
    const facts = [costing(10), costing(30), costing(5)];
    expect(fitted([{ facts, percent: 100 }], 20)).toEqual([[costing(10)]]);
  });

  it("counts a share in whole characters, and never gives more than the room", () => {
    expect(kept([kind(20, 50), kind(20, 50)], 99)).toEqual([4, 5]);
    expect(kept([kind(20, 33), kind(20, 33), kind(20, 34)], 95)).toEqual([3, 3, 3]);
  });
});
