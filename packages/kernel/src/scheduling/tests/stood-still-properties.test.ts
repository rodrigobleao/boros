import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Instant, InstantSchema } from "../../shared/instant.ts";
import { type StreamEvent, StreamEventSchema } from "../../state/events.ts";
import { choices, plan, policy } from "../../testing/arbitraries.ts";
import { type Turn, walk } from "../../testing/walk.ts";
import { hasStreamStoodStill } from "../stood-still.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const IS_WORK: Record<StreamEvent["type"], boolean> = {
  StreamOpened: true,
  StreamPlanned: true,
  StreamDivided: true,
  StreamReplanned: true,
  PlanningFailed: true,
  ReplanningFailed: true,
  RunSucceeded: true,
  RunFailed: true,
  RunWithoutTurn: true,
  RunOutOfReach: true,
  RunPastLimit: true,
  RunBlockedOutside: true,
  SetupCouldNotRun: true,
  RequestCalledInvalid: true,
  WorkStopped: true,
  StepRetryGranted: true,
  StepSealed: true,
  StepDiagnosed: true,
  DiagnosisFailed: true,
  AnalystSaidGoOn: true,
  AnalystSaidReplan: true,
  AnalystSaidEnd: true,
  AnalystSaidGoOnAtLadderEnd: true,
  AnalystSaidStopAtLadderEnd: true,
  AnalystFailed: true,
  GatesPassed: true,
  GatesFailed: true,
  GatesAskedAgain: true,
  GatesCouldNotRun: true,
  ShortMendOpened: true,
  MendWent: true,
  ChecksAwaited: true,
  EntryGatesAwaited: true,
  OwedRoundAwaited: true,
  ChangeAssessed: true,
  ChangeRecorded: true,
  ReviewPassed: true,
  ReviewRejected: true,
  ReviewFailed: true,
  StreamRebased: true,
  ClashJoined: true,
  JoinedReviewAsked: true,
  JoiningUndone: true,
  StreamMerged: true,
  TrunkAskedAgain: true,
  TrunkPassed: true,
  TrunkFailed: true,
  TrunkUnread: true,

  StreamParked: false,
  StreamResumed: false,
  StreamStopping: false,
  StreamAuthorized: false,
  AuthorizationHeld: false,
  AfterReplaced: false,
  UrgencySaid: false,
  UrgencyTakenBack: false,
  PlanningPostponed: false,
  RunPostponed: false,
  DiagnosisPostponed: false,
  ReplanningPostponed: false,
  AnalystPostponed: false,
  ReviewPostponed: false,
  ProcessesEnded: false,
  WorkStartLost: false,
  ChecksSent: false,
  ChecksToldStuck: false,
  StuckChecksWentOn: false,
  StreamGivingPlace: false,
  PlaceGiven: false,
  PlaceTakenAgain: false,
  PlanningStarted: false,
  RunStarted: false,
  DiagnosisStarted: false,
  ReplanningStarted: false,
  AnalystAsked: false,
  AnalystAskedAtLadderEnd: false,
};

const EVERY_KIND = StreamEventSchema.options.map((option) => option.shape.type.value);
const WORK = EVERY_KIND.filter((type) => IS_WORK[type]);
const WAITS_WITHOUT_PARK = EVERY_KIND.filter((type) => !IS_WORK[type] && type !== "StreamParked");

const happenedAt = (type: StreamEvent["type"], atMs: number) => ({
  body: { type },
  meta: { occurredAt: InstantSchema.parse(atMs) },
});

describe("every kind of event", () => {
  it.each(EVERY_KIND.map((type) => ({ type, isWork: IS_WORK[type] })))(
    "is work or is not: $type, $isWork",
    ({ type, isWork }) => {
      const history = [happenedAt("StepSealed", 0), happenedAt(type, HOUR_MS)];
      expect(hasStreamStoodStill(history, InstantSchema.parse(HOUR_MS))).toBe(!isWork);
    },
  );
});

describe("a log of any events at any instants", () => {
  const instantMs = fc.nat({ max: 10 * MINUTE_MS });
  const eventsOf = (types: readonly StreamEvent["type"][]) =>
    fc.array(
      fc.tuple(fc.constantFrom(...types), instantMs).map(([type, atMs]) => happenedAt(type, atMs)),
      { maxLength: 6 },
    );
  const before = eventsOf(EVERY_KIND);
  const work = fc.constantFrom(...WORK);
  const anyNow = instantMs.map((ms): Instant => InstantSchema.parse(ms));

  it("with no park since its last work stood still exactly when more than a minute passed since that work, whatever came before and whatever it waited for", async () => {
    await fc.assert(
      fc.property(
        before,
        work,
        instantMs,
        eventsOf(WAITS_WITHOUT_PARK),
        anyNow,
        (earlier, type, atMs, waits, now) => {
          const history = [...earlier, happenedAt(type, atMs), ...waits];
          expect(hasStreamStoodStill(history, now)).toBe(now > atMs + MINUTE_MS);
        },
      ),
    );
  });

  it("with a park since its last work stood still at any instant, also one before the park", async () => {
    const waits = eventsOf(WAITS_WITHOUT_PARK);
    await fc.assert(
      fc.property(before, instantMs, waits, anyNow, (earlier, parkedAtMs, since, now) => {
        const history = [...earlier, happenedAt("StreamParked", parkedAtMs), ...since];
        expect(hasStreamStoodStill(history, now)).toBe(true);
      }),
    );
  });

  it("with no work and no park did not stand still, since there is no work to count from", async () => {
    await fc.assert(
      fc.property(eventsOf(WAITS_WITHOUT_PARK), anyNow, (history, now) => {
        expect(hasStreamStoodStill(history, now)).toBe(false);
      }),
    );
  });
});

describe("a stream whose every answer takes an hour", () => {
  const isAnswerThatEndedWork = ({ command, events }: Turn) =>
    "ask" in command &&
    !("outcome" in command && command.outcome.kind === "postponed") &&
    events.some(({ type }) => type !== "AnalystAskedAtLadderEnd");

  it("did not stand still as an answer comes, unless that answer parked it or only says that its analyst is asked", async () => {
    const answered = new Set<string>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const turns = walk(steps, limits, picks, false);
        const history = turns.map(({ events }, hours) =>
          events.map(({ type }) => happenedAt(type, hours * HOUR_MS)),
        );
        turns.forEach((turn, hours) => {
          if (!isAnswerThatEndedWork(turn)) return;
          answered.add(turn.command.type);
          const upToAnswer = history.slice(0, hours + 1).flat();
          const now = InstantSchema.parse(hours * HOUR_MS);
          expect(hasStreamStoodStill(upToAnswer, now)).toBe(turn.after.status === "parked");
        });
      }),
    );
    expect([...answered]).toEqual(
      expect.arrayContaining(["ReportRun", "ReportGates", "ReportSeal", "ReportChange"]),
    );
  });
});
