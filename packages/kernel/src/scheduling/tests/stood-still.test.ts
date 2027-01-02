import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../../plan/run.ts";
import { InstantSchema } from "../../shared/instant.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { givePlace } from "../../testing/sessions-that-read.ts";
import { originNamed, streamWithoutEvents, tellStreamAt } from "../../testing/streams-with-logs.ts";
import {
  approved,
  authorize,
  cancel,
  changed,
  clashed,
  gaveUp,
  NAMED_CHANGES,
  ONE_STEP,
  passed,
  ran,
  resume,
  sealed,
  start,
  TWO_STEPS,
} from "../../testing/telling.ts";
import { hasStreamStoodStill } from "../stood-still.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

type Told = readonly [atMs: number, ...commands: object[]];

const askedWith = (plan: object) => ({ type: "PlanStream", intent: "a request", plan });
const asked = askedWith(TWO_STEPS);

const logOf = (told: readonly Told[]) =>
  told.reduce(
    (stream, [atMs, ...commands]) => tellStreamAt(TEST_POLICY, stream, atMs, ...commands),
    streamWithoutEvents("maps", originNamed("acme", "shop")),
  ).history;

const typesIn = (told: readonly Told[]) => logOf(told).map(({ body }) => body.type);

const stoodStillAt = (nowMs: number, ...told: readonly Told[]) =>
  hasStreamStoodStill(logOf(told), InstantSchema.parse(nowMs));

describe("a stream that was held", () => {
  const readyForSecondStep: Told = [0, asked, start, ran, passed, sealed];

  it.each<{ by: string; nowMs: number; told: readonly Told[]; lastSaid: string[] }>([
    {
      by: "a park, however short",
      nowMs: 2,
      told: [readyForSecondStep, [1, cancel], [2, resume, start]],
      lastSaid: ["StreamParked", "StreamResumed", "RunStarted"],
    },
    {
      by: "a park that its owner ended by letting its change in",
      nowMs: 1,
      told: [
        [0, askedWith(ONE_STEP), start, ran, passed, sealed, changed(NAMED_CHANGES.secret), approved],
        [1, authorize],
      ],
      lastSaid: ["StreamParked", "StreamAuthorized"],
    },
    {
      by: "a pause, which leaves no event",
      nowMs: HOUR_MS,
      told: [readyForSecondStep],
      lastSaid: ["StepSealed"],
    },
    {
      by: "a place given away",
      nowMs: HOUR_MS,
      told: [
        readyForSecondStep,
        [1, start],
        [HOUR_MS - 2, givePlace],
        [HOUR_MS - 1, gaveUp],
        [HOUR_MS, start],
      ],
      lastSaid: ["StreamGivingPlace", "PlaceGiven", "RunStarted"],
    },
    {
      by: "a wait for a place, though its run is said to start now",
      nowMs: HOUR_MS,
      told: [
        [0, asked],
        [HOUR_MS, start],
      ],
      lastSaid: ["StreamPlanned", "RunStarted"],
    },
    {
      by: "a wait for its runtime",
      nowMs: HOUR_MS,
      told: [
        readyForSecondStep,
        [
          1,
          start,
          {
            type: "ReportRun",
            ask: 0,
            outcome: { kind: "postponed", until: HOUR_MS, why: "out of quota" },
            usage: NO_USAGE,
          },
        ],
        [HOUR_MS, start],
      ],
      lastSaid: ["RunPostponed", "RunStarted"],
    },
    {
      by: "a wait for another stream, whose name changed a moment ago",
      nowMs: HOUR_MS,
      told: [
        [0, asked],
        [HOUR_MS, { type: "ReplaceAfter", replaced: "books", replacement: "books-2" }, start],
      ],
      lastSaid: ["AfterReplaced", "RunStarted"],
    },
    {
      by: "a boros that was off, which ended what was left and found a start lost as it came back",
      nowMs: HOUR_MS,
      told: [
        [0, asked, start],
        [
          HOUR_MS,
          { type: "RecordProcessesEnded", work: "run", effect: "effect-1", count: 2 },
          { type: "RecordWorkStartLost", work: "run", effect: "effect-1", ending: { kind: "not_known" } },
        ],
      ],
      lastSaid: ["ProcessesEnded", "WorkStartLost"],
    },
  ])("stood still: $by", ({ nowMs, told, lastSaid }) => {
    expect(typesIn(told).slice(-lastSaid.length)).toEqual(lastSaid);
    expect(stoodStillAt(nowMs, ...told)).toBe(true);
  });
});

describe("a stream that goes straight from one piece of work to the next", () => {
  it("did not stand still after a run that took an hour, nor after the gates that followed for another", () => {
    const upToRun: readonly Told[] = [
      [0, asked, start],
      [HOUR_MS, ran],
    ];
    expect(stoodStillAt(HOUR_MS, ...upToRun)).toBe(false);
    expect(stoodStillAt(2 * HOUR_MS, ...upToRun, [2 * HOUR_MS, passed, sealed, start])).toBe(false);
  });

  it("did not stand still when a clash with the trunk sends it straight to a run", () => {
    const upToClash: readonly Told[] = [
      [0, askedWith(ONE_STEP), start, ran, passed, sealed, changed(), approved],
      [HOUR_MS, clashed],
    ];
    expect(typesIn(upToClash).slice(-2)).toEqual(["ReviewPassed", "StepRetryGranted"]);
    expect(stoodStillAt(HOUR_MS, ...upToClash, [HOUR_MS, start])).toBe(false);
  });

  it("did not stand still after a park that was followed by work", () => {
    const told: readonly Told[] = [
      [0, asked, start, cancel, gaveUp],
      [HOUR_MS, resume, start],
      [2 * HOUR_MS, ran],
    ];
    expect(typesIn(told)).toContain("StreamParked");
    expect(stoodStillAt(2 * HOUR_MS, ...told)).toBe(false);
  });
});

describe("the time between the last work of a stream and now", () => {
  it.each([
    { passedMs: 0, stoodStill: false },
    { passedMs: MINUTE_MS - 1, stoodStill: false },
    { passedMs: MINUTE_MS, stoodStill: false },
    { passedMs: MINUTE_MS + 1, stoodStill: true },
  ])("of $passedMs milliseconds has it stood still: $stoodStill", ({ passedMs, stoodStill }) => {
    expect(stoodStillAt(HOUR_MS + passedMs, [0, asked], [HOUR_MS, start, ran])).toBe(stoodStill);
  });

  it("is no standing still when the clock was set back", () => {
    expect(stoodStillAt(0, [HOUR_MS, asked])).toBe(false);
    expect(stoodStillAt(1, [HOUR_MS, asked, start], [0, ran])).toBe(false);
  });

  it("is not there in a log with no event", () => {
    expect(stoodStillAt(HOUR_MS)).toBe(false);
  });
});
