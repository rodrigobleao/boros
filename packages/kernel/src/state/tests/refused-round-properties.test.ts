import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../../effects/effects.ts";
import { evolve } from "../../evolve/evolve.ts";
import { plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { approved, rebasedAs, refusedAtOnceBy, reviewing, told } from "../../testing/telling.ts";
import { commitNumber, type Turn, walk, walkFrom } from "../../testing/walk.ts";
import type { StreamEvent } from "../events.ts";
import type { Progress } from "../progress.ts";
import type { RefusedRound } from "../refused-round.ts";
import { ABSENT, type StreamState } from "../state.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 400, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

type Folder = {
  readonly refused: { readonly gate: string; readonly purpose: string } | undefined;
  readonly commit: string | undefined;
  readonly hasRunUnderWay: boolean;
};

const EMPTY_FOLDER: Folder = { refused: undefined, commit: undefined, hasRunUnderWay: false };

function readFolderAfter(folder: Folder, event: StreamEvent): Folder {
  const withOtherWork = { ...folder, refused: undefined, hasRunUnderWay: false };
  switch (event.type) {
    case "RunStarted":
      return { ...folder, hasRunUnderWay: true };
    case "RunPostponed":
    case "PlaceGiven":
    case "RunWithoutTurn":
    case "RunBlockedOutside":
    case "SetupCouldNotRun":
      return { ...folder, hasRunUnderWay: false };
    case "RunSucceeded":
    case "RunFailed":
    case "RunOutOfReach":
    case "RunPastLimit":
    case "GatesPassed":
    case "StreamReplanned":
      return withOtherWork;
    case "RequestCalledInvalid":
      return event.work === "run" ? withOtherWork : folder;
    case "StreamResumed":
      return event.outsideTry?.asksAgain === "gates" ? { ...folder, refused: undefined } : folder;
    case "StreamParked":
      return folder.hasRunUnderWay ? withOtherWork : folder;
    case "StepRetryGranted":
      return event.clean || event.feedback.kind === "conflict" ? withOtherWork : folder;
    case "StepSealed":
      return { ...withOtherWork, commit: event.commit };
    case "StreamRebased":
      return { ...withOtherWork, commit: event.head };
    case "GatesFailed":
      return { ...folder, refused: { gate: event.gate, purpose: event.purpose } };
    default:
      return folder;
  }
}

function progressKeptBy(state: StreamState): Progress | undefined {
  if (state.status === "parked" || state.status === "stopping") return progressKeptBy(state.at);
  return "refusedRound" in state ? state : undefined;
}

type Seen = { readonly folder: Folder; readonly after: StreamState; readonly round: RefusedRound };

function readRoundsKeptInTurns(from: Folder, turns: readonly Turn[]): Seen[] {
  let folder = from;
  return turns.flatMap(({ events, after }) => {
    folder = events.reduce(readFolderAfter, folder);
    const progress = progressKeptBy(after);
    if (progress === undefined) return [];
    const { refusedRound: round } = progress;
    expect(round?.gate).toBe(folder.refused?.gate);
    expect(round?.purpose).toBe(folder.refused?.purpose);
    return round === undefined ? [] : [{ folder, after, round }];
  });
}

const REBASED = commitNumber(9);
const REFUSED_ON_TOP_OF_TRUNK = told(
  TEST_POLICY,
  reviewing(),
  approved,
  rebasedAs(REBASED),
  refusedAtOnceBy("tests"),
).after;
const FOLDER_REFUSED_ON_TOP: Folder = {
  refused: { gate: "tests", purpose: "integration" },
  commit: REBASED,
  hasRunUnderWay: false,
};

describe("the round that refused the work of a stream, whatever is asked of it and in whatever order", () => {
  it("is kept while the folder holds that work, and only then, with the commit that it judged", async () => {
    const purposesOfParks = new Set<string>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const seen = [
          ...readRoundsKeptInTurns(EMPTY_FOLDER, walk(steps, limits, picks, true)),
          ...readRoundsKeptInTurns(
            FOLDER_REFUSED_ON_TOP,
            walkFrom(REFUSED_ON_TOP_OF_TRUNK, steps, limits, picks, true),
          ),
        ];
        for (const { folder, after, round } of seen) {
          expect("head" in round ? round.head : folder.commit).toBe(folder.commit);
          if (after.status !== "parked" || after.reason !== "blocked_outside") continue;
          expect(after.outsideCause).toMatchObject({ kind: "gate", gate: folder.refused?.gate });
          purposesOfParks.add(round.purpose);
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect([...purposesOfParks]).toEqual(expect.arrayContaining(["integration", "step"]));
  });
});

describe("a log whose parks say no cause outside, as those written before", () => {
  it("folds to the same state but for that cause, and asks for the same effects", async () => {
    let parks = 0;
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let older: StreamState = ABSENT;
        for (const { before, events, after } of walk(steps, limits, picks, true)) {
          const written = events.map((event): StreamEvent => {
            if (event.type !== "StreamParked" || event.outsideCause === undefined) return event;
            const { outsideCause: _outsideCause, ...asBefore } = event;
            parks += 1;
            return asBefore;
          });
          expect(effectsAfter(older, written).effects).toEqual(effectsAfter(before, events).effects);
          older = written.reduce(evolve, older);
          const { outsideCause: _cause, ...withoutCause } = { outsideCause: undefined, ...after };
          expect(older).toStrictEqual(withoutCause);
        }
      }),
    );
    expect(parks).toBeGreaterThan(0);
  });
});
