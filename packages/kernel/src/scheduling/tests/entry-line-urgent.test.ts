import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StreamId } from "../../shared/ids.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  originNamed,
  type StreamKeptWithLog,
  streamWithoutEvents,
  tellStreamAt,
} from "../../testing/streams-with-logs.ts";
import {
  changed,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  ran,
  rebasedAs,
  roundOwed,
  sealed,
  start,
} from "../../testing/telling.ts";
import { commitNumber, instantAt } from "../../testing/walk.ts";
import { linesOfStreamsReadyToEnter } from "../entry-line.ts";

const SHOP = originNamed("acme", "shop");
const SITE = originNamed("acme", "site");
const NOW = instantAt(100);
const NONE: ReadonlySet<StreamId> = new Set();
const plan = { type: "PlanStream", intent: "a request", plan: ONE_STEP };
const upToTheLine = [plan, start, ran, passed, sealed, changed(NAMED_CHANGES.text)];

const readyAt = (id: string, instant: number, origin = SHOP) =>
  tellStreamAt(TEST_POLICY, streamWithoutEvents(id, origin), instant, ...upToTheLine);
const onTopOfTrunk = (stream: StreamKeptWithLog) =>
  tellStreamAt(TEST_POLICY, stream, 90, rebasedAs(commitNumber(8)));
const idsOf = (...streams: StreamKeptWithLog[]) => new Set(streams.map(({ id }) => id));

function orderOf(
  streams: readonly StreamKeptWithLog[],
  urgent: ReadonlySet<StreamId>,
  { underWay = NONE, back = NONE } = {},
): StreamId[] {
  const lines = linesOfStreamsReadyToEnter(streams, NOW, underWay, back, urgent);
  return lines.flatMap(({ first, behind }) => [first, ...behind]);
}

describe("an urgent stream in the line to the trunk", () => {
  const [early, middle, late] = [readyAt("early", 10), readyAt("middle", 20), readyAt("late", 30)];

  it("goes first when no entry began, and the others keep the order they became ready in", () => {
    expect(orderOf([middle, early, late], idsOf(late))).toEqual(["late", "early", "middle"]);
  });

  it("goes right behind the one whose entry is under way, or whose log shows that it went on", () => {
    const underWay = idsOf(middle);
    expect(orderOf([early, middle, late], idsOf(late), { underWay })).toEqual(["middle", "late", "early"]);
    const streams = [early, onTopOfTrunk(middle), late];
    expect(orderOf(streams, idsOf(late))).toEqual(["middle", "late", "early"]);
  });

  it("does not overtake one that waits at the trunk for the round it owes", () => {
    const owing = tellStreamAt(TEST_POLICY, early, 90, roundOwed);
    expect(orderOf([owing, middle, late], idsOf(late))).toEqual(["early", "late", "middle"]);
  });

  it("goes before one that came back after it waited outside the line, whose entry did not begin again", () => {
    const streams = [onTopOfTrunk(early), middle, late];
    expect(orderOf(streams, idsOf(late), { back: idsOf(early) })).toEqual(["late", "early", "middle"]);
  });

  it("goes with other urgent ones in the order they were created, whichever became ready first", () => {
    expect(orderOf([late, early, middle], idsOf(early, late))).toEqual(["late", "early", "middle"]);
    expect(orderOf([early, late, middle], idsOf(early, late))).toEqual(["early", "late", "middle"]);
  });

  it("does not overtake one of two whose entries both began, as older logs may show", () => {
    const [one, other] = [onTopOfTrunk(early), onTopOfTrunk(middle)];
    expect(orderOf([one, other], idsOf(other))).toEqual(["early", "middle"]);
    const underWay = idsOf(early, middle);
    expect(orderOf([early, middle], idsOf(middle), { underWay })).toEqual(["early", "middle"]);
  });

  it("changes the line of its own project alone", () => {
    const ofSite = [readyAt("site-early", 10, SITE), readyAt("site-late", 20, SITE)];
    const lines = linesOfStreamsReadyToEnter([early, late, ...ofSite], NOW, NONE, NONE, idsOf(late));
    expect(lines).toEqual([
      { ...SHOP, first: "late", behind: ["early"] },
      { ...SITE, first: "site-early", behind: ["site-late"] },
    ]);
  });
});

type Entry = {
  readonly stream: StreamKeptWithLog;
  readonly beginning: "none" | "under way" | "in its log" | "before it came back";
  readonly isUrgent: boolean;
};

const entryDrawn = fc.record({
  instant: fc.integer({ min: 1, max: 6 }),
  beginning: fc.constantFrom<Entry["beginning"][]>(
    ...(["none", "none", "none", "under way", "in its log", "before it came back"] as const),
  ),
  isUrgent: fc.boolean(),
});

const entriesOfLine: fc.Arbitrary<Entry[]> = fc
  .array(entryDrawn, { minLength: 1, maxLength: 8 })
  .map((drawn) =>
    drawn.map(({ instant, beginning, isUrgent }, index) => {
      const ready = readyAt(`s${index}`, instant);
      const wentOn = beginning === "in its log" || beginning === "before it came back";
      return { stream: wentOn ? onTopOfTrunk(ready) : ready, beginning, isUrgent };
    }),
  );

const hasBegun = ({ beginning }: Entry) => beginning === "under way" || beginning === "in its log";
const idsWhere = (entries: readonly Entry[], keep: (entry: Entry) => boolean) =>
  idsOf(...entries.filter(keep).map(({ stream }) => stream));

function orderTodayAndWithUrgent(entries: readonly Entry[]) {
  const streams = entries.map(({ stream }) => stream);
  const underWay = idsWhere(entries, ({ beginning }) => beginning === "under way");
  const back = idsWhere(entries, ({ beginning }) => beginning === "before it came back");
  const urgent = idsWhere(entries, ({ isUrgent }) => isUrgent);
  return {
    today: orderOf(streams, NONE, { underWay, back }),
    line: orderOf(streams, urgent, { underWay, back }),
  };
}

describe("the line of any streams, of which some are urgent and some began to enter", () => {
  it("has those whose entry began as today, then the urgent ones as created, then the others as today", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(entriesOfLine, (entries) => {
        const { today, line } = orderTodayAndWithUrgent(entries);
        const begun = idsWhere(entries, hasBegun);
        const urgent = idsWhere(entries, (entry) => entry.isUrgent && !hasBegun(entry));
        const others = idsWhere(entries, (entry) => !entry.isUrgent && !hasBegun(entry));
        const inOrderOfToday = (ids: ReadonlySet<StreamId>) => today.filter((id) => ids.has(id));

        expect(line).toEqual([...inOrderOfToday(begun), ...urgent, ...inOrderOfToday(others)]);
        if (line.join() !== today.join()) seen.add("passed an older one");
        if (begun.size > 0 && urgent.size > 1) seen.add("several behind one that began");
      }),
    );
    expect(seen.size).toBe(2);
  });

  it("has the first whose entry is under way first, and is the one of today with none urgent", async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(entriesOfLine, (entries) => {
        const { today, line } = orderTodayAndWithUrgent(entries);
        if (entries.some(hasBegun)) {
          expect(line[0]).toBe(today[0]);
          seen.add("one began");
        }
        const withNone = orderTodayAndWithUrgent(entries.map((entry) => ({ ...entry, isUrgent: false })));
        expect(withNone.line).toEqual(today);
        if (today.length > 1) seen.add("several");
      }),
    );
    expect(seen.size).toBe(2);
  });
});
