import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Policy } from "../../policy/policy.ts";
import type { StreamCommand } from "../../state/commands.ts";
import { isJoiningBeingRead } from "../../state/evolution.ts";
import { hasReadingGivenPlace, type StreamState } from "../../state/state.ts";
import { policy } from "../../testing/arbitraries.ts";
import {
  applyCommandAt,
  originNamed,
  type StreamKeptWithLog,
  streamWithoutEvents,
  tellStreamAt,
} from "../../testing/streams-with-logs.ts";
import { passed, ran, sealed, start } from "../../testing/telling.ts";
import { answers, askOf, instantAt, steering } from "../../testing/walk.ts";
import { SOME_PLAN } from "../../testing/walk-examples.ts";
import { type EntryLine, linesOfStreamsReadyToEnter } from "../entry-line.ts";

const ORIGINS = [originNamed("acme", "shop"), originNamed("acme", "site"), originNamed("other", "shop")];
type ProjectOrigin = (typeof ORIGINS)[number];

const upToItsChange = [
  { type: "PlanStream", intent: "a request", plan: SOME_PLAN },
  start,
  ran,
  passed,
  sealed,
];

type Walker = {
  readonly created: number;
  stream: StreamKeptWithLog;
  readyAt: number;
  integrationBegan: boolean;
  wereJoinedPlacesReadSince: boolean;
  integrationIsUnderWay: boolean;
  isWaitingOutsideLine: boolean;
  isBackAfterWait: boolean;
};

type Seen = {
  readonly joined: Record<string, number>;
  readonly left: Record<string, number>;
  longestLine: number;
  firstRefusedAheadOfOthers: number;
  sameInstant: number;
  begunLaterByTheClockThanOneBehind: number;
  backBehindOneThatBeganMeanwhile: number;
  enteredWhileReviewWaited: number;
  turnHadBackFromOneThatBeganMeanwhile: number;
};

const READY: readonly StreamState["status"][] = ["integrating", "reverifying", "proving"];
const isReady = (state: StreamState) => READY.includes(state.status) || isJoiningBeingRead(state);

const TURNS_MORE_THAT_A_HOLD_LASTS = 30;
const instantOfLineAt = (turn: number) => instantAt(Math.max(turn - TURNS_MORE_THAT_A_HOLD_LASTS, 0));

function isReviewOfJoiningWaitingAt(state: StreamState, turn: number): boolean {
  if (!isJoiningBeingRead(state)) return false;
  return (
    hasReadingGivenPlace(state) || (state.hold !== undefined && state.hold.until > instantOfLineAt(turn))
  );
}

const countOneMore = (counts: Record<string, number>, name = "nothing") => {
  counts[name] = (counts[name] ?? 0) + 1;
};

function openWalkers(ofEachProject: number, limits: Policy): Walker[] {
  return Array.from({ length: ofEachProject }).flatMap((_, round) =>
    ORIGINS.map((origin, place) => {
      const created = round * ORIGINS.length + place;
      const stream = tellStreamAt(limits, streamWithoutEvents(`s${created}`, origin), 0, ...upToItsChange);
      return {
        created,
        stream,
        readyAt: 0,
        integrationBegan: false,
        wereJoinedPlacesReadSince: false,
        integrationIsUnderWay: false,
        isWaitingOutsideLine: false,
        isBackAfterWait: false,
      };
    }),
  );
}

function tellWalker(
  walker: Walker,
  command: StreamCommand,
  instant: number,
  limits: Policy,
  seen: Seen,
): void {
  const before = walker.stream;
  const after = applyCommandAt(limits, before, instant, command);
  const happened = after.history.slice(before.history.length).map(({ body }) => body);
  walker.stream = after;
  if (!isReady(before.state) && isReady(after.state)) {
    walker.readyAt = instant;
    countOneMore(seen.joined, happened[0]?.type);
  }
  if (isReady(before.state) && !isReady(after.state)) {
    const last = happened.at(-1);
    countOneMore(seen.left, last?.type === "StreamParked" ? last.reason : last?.type);
    walker.integrationBegan = false;
    walker.wereJoinedPlacesReadSince = false;
  }
  if (happened.some(({ type }) => type === "JoinedReviewAsked")) walker.wereJoinedPlacesReadSince = true;
  if ("ask" in command || !isReady(after.state)) {
    walker.integrationIsUnderWay = false;
    walker.isBackAfterWait = false;
  }
}

function goOutsideLineOrComeBack(walker: Walker, choice: number): boolean {
  if (walker.isWaitingOutsideLine) {
    walker.isWaitingOutsideLine = false;
    walker.isBackAfterWait = true;
    return true;
  }
  if (!walker.integrationIsUnderWay || choice % 3 > 0) return false;
  walker.isWaitingOutsideLine = true;
  walker.integrationBegan = false;
  walker.integrationIsUnderWay = false;
  return true;
}

function isJoinedOrPutOff(command: StreamCommand): boolean {
  if (command.type === "ReportIntegration") return command.outcome.kind === "joined";
  return command.type === "ReportReview" && command.outcome.kind === "postponed";
}

function commandFor({ stream, integrationIsUnderWay }: Walker, turn: number, choice: number) {
  const { state } = stream;
  const [kind, rest] = [choice % 8, Math.floor(choice / 8)];
  const steered = state.status === "parked" || kind === 7 || (state.status === "reverifying" && kind > 5);
  if (steered) return steering()[rest % steering().length];
  if (isReady(state) && !isJoiningBeingRead(state) && !integrationIsUnderWay) return undefined;
  const failed: StreamCommand = { type: "ReportEffectFailure", ask: askOf(state), why: "no answer" };
  const options = [...answers(state, turn), ...(isReady(state) ? [failed] : [])];
  const mayLeadToReviewThatWaits = state.status === "integrating" || isJoiningBeingRead(state);
  const leadsToReviewThatWaits =
    mayLeadToReviewThatWaits && kind > 1 && kind < 5 ? options.find(isJoinedOrPutOff) : undefined;
  return leadsToReviewThatWaits ?? (kind < 4 ? options[0] : options[rest % options.length]);
}

function expectLineOfProject(line: EntryLine, ofProject: readonly Walker[], seen: Seen): void {
  const members = [line.first, ...line.behind].flatMap((id) =>
    ofProject.filter(({ stream }) => stream.id === id),
  );
  const waiting = members.filter(({ integrationBegan }) => !integrationBegan);
  waiting.slice(1).forEach((later, index) => {
    const earlier = waiting[index] ?? later;
    expect(earlier.readyAt).toBeLessThanOrEqual(later.readyAt);
    if (earlier.readyAt === later.readyAt) expect(earlier.created).toBeLessThan(later.created);
  });
  seen.longestLine = Math.max(seen.longestLine, members.length);
  if (new Set(members.map(({ readyAt }) => readyAt)).size < members.length) seen.sameInstant += 1;
  const begun = members.find(({ integrationBegan }) => integrationBegan);
  if (begun && waiting.some(({ isBackAfterWait }) => isBackAfterWait))
    seen.backBehindOneThatBeganMeanwhile += 1;
  if (begun && waiting.some(({ readyAt }) => readyAt < begun.readyAt)) {
    seen.begunLaterByTheClockThanOneBehind += 1;
  }
}

function expectOneEntryAtATime(
  walkers: readonly Walker[],
  lines: readonly EntryLine[],
  origin: ProjectOrigin,
  turn: number,
  seen: Seen,
): void {
  const walkersOfProject = walkers.filter(({ stream }) => stream.origin === origin);
  const isAside = ({ stream }: Walker) => isReviewOfJoiningWaitingAt(stream.state, turn);
  const ofProject = walkersOfProject.filter((each) => !each.isWaitingOutsideLine && !isAside(each));
  const ready = ofProject.filter(({ stream }) => isReady(stream.state)).map(({ stream }) => stream.id);
  const linesOfProject = lines.filter(
    ({ organization, project }) => organization === origin.organization && project === origin.project,
  );
  expect(linesOfProject).toHaveLength(ready.length > 0 ? 1 : 0);
  expect(linesOfProject.flatMap(({ first, behind }) => [first, ...behind]).sort()).toEqual(ready.sort());
  const begun = ofProject.filter(({ integrationBegan }) => integrationBegan);
  const withPlacesRead = begun.filter(({ wereJoinedPlacesReadSince }) => wereJoinedPlacesReadSince);
  expect(begun.length - withPlacesRead.length).toBeLessThanOrEqual(1);
  const mayLead = (withPlacesRead.length > 0 ? withPlacesRead : begun).map(({ stream }) => stream.id);
  if (mayLead.length > 0) expect(mayLead).toContain(linesOfProject[0]?.first);
  if (begun.length > 1) seen.turnHadBackFromOneThatBeganMeanwhile += 1;
  if (begun.length > 0 && walkersOfProject.some((each) => each.integrationBegan && isAside(each)))
    seen.enteredWhileReviewWaited += 1;
  for (const line of linesOfProject) expectLineOfProject(line, ofProject, seen);
}

type Pick = { readonly who: number; readonly choice: number; readonly clockMoves: number };

const INSTANT_AT_THE_START = 1_000;

const WITHOUT_SHRINKING = { endOnFailure: true };

function walkTogether(ofEachProject: number, limits: Policy, picks: readonly Pick[], seen: Seen): void {
  const walkers = openWalkers(ofEachProject, limits);
  let now = INSTANT_AT_THE_START;
  picks.forEach(({ who, choice, clockMoves }, turn) => {
    now += clockMoves;
    const idsOf = (chosen: readonly Walker[]) => new Set(chosen.map(({ stream }) => stream.id));
    const underWay = idsOf(walkers.filter(({ integrationIsUnderWay }) => integrationIsUnderWay));
    const back = idsOf(walkers.filter(({ isBackAfterWait }) => isBackAfterWait));
    const inLine = walkers.filter(({ isWaitingOutsideLine }) => !isWaitingOutsideLine);
    const streams = inLine.map(({ stream }) => stream);
    const lines = linesOfStreamsReadyToEnter(streams, instantOfLineAt(turn), underWay, back);
    const walker = walkers[who % walkers.length];
    if (!walker) return;
    expectOneEntryAtATime(walkers, lines, walker.stream.origin, turn, seen);
    if (goOutsideLineOrComeBack(walker, choice)) return;
    const lineItLeads = lines.find(({ first }) => first === walker.stream.id);
    const command = commandFor(walker, turn, choice);
    if (command) tellWalker(walker, command, now, limits, seen);
    else if (lineItLeads) {
      walker.integrationBegan = true;
      walker.integrationIsUnderWay = true;
    }
    const isBackToRepair = lineItLeads !== undefined && walker.stream.state.status === "ready";
    if (isBackToRepair && lineItLeads.behind.length > 0) seen.firstRefusedAheadOfOthers += 1;
  });
}

const picks = fc.array(
  fc.record({
    who: fc.nat(),
    choice: fc.nat(),
    clockMoves: fc.constantFrom(0, 0, 1, 1, 2, -3),
  }),
  { minLength: 80, maxLength: 200, size: "max" },
);

describe("several streams of several projects, of which only the first of each line has its integration carried out", () => {
  it("never have two integrations of one project carried out or checked at the same time, and none that began is overtaken, but by one that began before it and whose review waited", async () => {
    const seen: Seen = {
      joined: {},
      left: {},
      longestLine: 0,
      firstRefusedAheadOfOthers: 0,
      sameInstant: 0,
      begunLaterByTheClockThanOneBehind: 0,
      backBehindOneThatBeganMeanwhile: 0,
      enteredWhileReviewWaited: 0,
      turnHadBackFromOneThatBeganMeanwhile: 0,
    };
    await fc.assert(
      fc.property(fc.integer({ min: 2, max: 4 }), policy, picks, (ofEachProject, limits, chosen) =>
        walkTogether(ofEachProject, limits, chosen, seen),
      ),
      WITHOUT_SHRINKING,
    );
    expect(Object.keys(seen.joined).sort()).toEqual([
      "ChangeAssessed",
      "ReviewPassed",
      "StreamAuthorized",
      "StreamResumed",
    ]);
    expect(Object.keys(seen.left)).toEqual(
      expect.arrayContaining(["StreamMerged", "StepRetryGranted", "cancelled", "effect_failed"]),
    );
    expect(seen.longestLine).toBeGreaterThanOrEqual(3);
    expect(seen.firstRefusedAheadOfOthers).toBeGreaterThan(0);
    expect(seen.sameInstant).toBeGreaterThan(0);
    expect(seen.begunLaterByTheClockThanOneBehind).toBeGreaterThan(0);
    expect(seen.backBehindOneThatBeganMeanwhile).toBeGreaterThan(0);
    expect(seen.enteredWhileReviewWaited).toBeGreaterThan(0);
    expect(seen.turnHadBackFromOneThatBeganMeanwhile).toBeGreaterThan(0);
  });
});
