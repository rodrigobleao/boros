import { ABSENT, evolve, InstantSchema, isOver, MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { plan as anyPlan, policy as anyPolicy, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { historyOfBodies, opened, parked, planned } from "../../testing/stored.ts";
import {
  assessed,
  COMMIT,
  enteredTrunk,
  retryAfter,
  runStarted,
  runSucceeded,
  sealed,
} from "../../testing/weekly-readings.ts";
import { measureTimesOfStream } from "../stream-times.ts";

const START = 100 * MS_PER_MINUTE;
const LAST = 1_000 * MS_PER_MINUTE;

type Told = readonly [minutesToNext: number, body: unknown];

function timesOf(told: readonly Told[], since = 0, until?: number) {
  let instant = START;
  const bodies = told.map(([minutes, body]) => {
    const at = instant;
    instant += minutes * MS_PER_MINUTE;
    return [at, body] as const;
  });
  const days = { since: InstantSchema.parse(since), until: InstantSchema.parse(until ?? instant) };
  return measureTimesOfStream(historyOfBodies("books", bodies), days);
}

const minutes = (count: number) => count * MS_PER_MINUTE;
const heldFor = (count: number) => ({
  runtime: "fake",
  until: START + minutes(count),
  why: "Out of quota.",
});
const postponed = (heldMinutes: number) => ({
  type: "RunPostponed",
  step: 0,
  attempt: 1,
  usage: NO_USAGE,
  ...heldFor(heldMinutes),
});
const work: Told[] = [
  [0, planned()],
  [0, runStarted()],
  [0, runSucceeded(0)],
];
const change: Told[] = [...work, ...sealed().map((body): Told => [0, body])];

describe("the time that a stream worked and waited", () => {
  it.each<[string, Told[], string]>([
    ["is planned next", [[7, opened]], "its turn to start"],
    ["starts a step next", [[7, planned()]], "its turn to start"],
    ["enters the trunk next", [...change, [7, assessed()]], "its turn to enter the trunk"],
    [
      "was parked",
      [
        [0, planned()],
        [7, parked("It gave up.")],
      ],
      "parked as attempts_exhausted",
    ],
    [
      "is judged at the remote",
      [...work, [7, { type: "ChecksAwaited", purpose: "step" }]],
      "the checks at the remote",
    ],
    [
      "is judged whole at the remote",
      [...change, [7, { type: "ChecksAwaited", purpose: "change" }]],
      "the checks at the remote",
    ],
    [
      "is judged at the remote on top of a trunk that moved",
      [
        ...change,
        [0, assessed()],
        [0, { type: "StreamRebased", head: COMMIT }],
        [7, { type: "ChecksAwaited", purpose: "integration" }],
      ],
      "the checks at the remote",
    ],
  ])("is a wait, by what it waited for, while it %s", (_what, told, awaited) => {
    expect(timesOf(told)).toEqual({ workedMs: 0, waitedMs: { [awaited]: minutes(7) } });
  });

  it("is work while an agent or a gate is at it, and nothing once it is in the trunk", () => {
    const told: Told[] = [
      [1, planned()],
      [2, runStarted()],
      [4, runSucceeded(0)],
      ...sealed().map((body): Told => [0, body]),
      [8, assessed()],
      [16, enteredTrunk],
    ];
    expect(timesOf(told)).toEqual({
      workedMs: minutes(6),
      waitedMs: { "its turn to start": minutes(1), "its turn to enter the trunk": minutes(8) },
    });
  });

  it("adds up what it waited for more than once", () => {
    const told: Told[] = [
      [3, planned()],
      [0, parked("Stopped.", "effect_failed")],
      [4, { type: "StreamResumed" }],
      [2, parked("Stopped.", "effect_failed")],
    ];
    expect(timesOf(told).waitedMs).toEqual({
      "its turn to start": minutes(7),
      "parked as effect_failed": minutes(2),
    });
  });

  it.each(["cancelled", "after_ended"])(
    "ends when it is parked as %s, since nobody waits for it",
    (reason) => {
      expect(
        timesOf([
          [1, planned()],
          [500, parked("Over.", reason)],
        ]),
      ).toEqual({
        workedMs: 0,
        waitedMs: { "its turn to start": minutes(1) },
      });
    },
  );

  it("is a wait for a runtime on hold until the hold ends, and what comes next after that", () => {
    const held: Told[] = [
      [0, planned()],
      [0, runStarted()],
    ];
    expect(timesOf([...held, [30, postponed(20)]])).toEqual({
      workedMs: 0,
      waitedMs: { "a runtime on hold": minutes(20), "its turn to start": minutes(10) },
    });
    expect(timesOf([...held, [5, postponed(20)], [2, runStarted()]])).toEqual({
      workedMs: minutes(2),
      waitedMs: { "a runtime on hold": minutes(5) },
    });
  });

  it("counts a clash with the trunk as work on it again", () => {
    const told: Told[] = [
      ...change,
      [1, assessed()],
      [0, retryAfter({ kind: "conflict" })],
      [6, runStarted(0, 2)],
    ];
    expect(timesOf(told)).toEqual({
      workedMs: minutes(6),
      waitedMs: { "its turn to enter the trunk": minutes(1) },
    });
  });

  it("adds up to all the time since it opened, in every state that a stream not yet over may be in", async () => {
    const lives = fc.tuple(anyPlan, anyPolicy, fc.array(fc.nat(), { maxLength: 60 }));
    await fc.assert(
      fc.property(lives, ([steps, limits, picks]) => {
        const told: Told[] = [];
        let state = ABSENT;
        for (const event of walk(steps, limits, picks, true).flatMap(({ events }) => events)) {
          state = evolve(state, event);
          if (isOver(state)) break;
          told.push([1, event]);
        }
        const { workedMs, waitedMs } = timesOf(told);
        const waited = Object.values(waitedMs).reduce((total, each) => total + each, 0);
        expect(workedMs + waited).toBe(minutes(told.length));
      }),
    );
  });

  it("is of the days asked about alone, whatever began before them or went on after", () => {
    const told: Told[] = [
      [10, planned()],
      [10, runStarted()],
    ];
    expect(timesOf(told, START + minutes(4), START + minutes(13))).toEqual({
      workedMs: minutes(3),
      waitedMs: { "its turn to start": minutes(6) },
    });
    expect(timesOf(told, START + minutes(20), LAST)).toEqual({
      workedMs: LAST - START - minutes(20),
      waitedMs: {},
    });
    expect(timesOf(told, 0, START)).toEqual({ workedMs: 0, waitedMs: {} });
  });
});
