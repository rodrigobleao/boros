import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type ChangeEvent,
  changeEventSchemas,
  type LadderEvent,
  ladderEventSchemas,
  type PlanningEvent,
  planningEventSchemas,
  type SteeringEvent,
  type StepEvent,
  type StreamEvent,
  StreamEventSchema,
  steeringEventSchemas,
  stepEventSchemas,
} from "../events.ts";

const MEMBERS_OF_EACH_FAMILY = {
  planning: [
    "StreamOpened",
    "PlanningStarted",
    "PlanningFailed",
    "PlanningPostponed",
    "StreamPlanned",
    "StreamDivided",
  ],
  step: [
    "RunStarted",
    "RunSucceeded",
    "RunFailed",
    "RunWithoutTurn",
    "RunOutOfReach",
    "RunPastLimit",
    "RunBlockedOutside",
    "SetupCouldNotRun",
    "RunPostponed",
    "StreamGivingPlace",
    "PlaceGiven",
    "PlaceTakenAgain",
    "RequestCalledInvalid",
    "ChecksAwaited",
    "ChecksSent",
    "ChecksToldStuck",
    "StuckChecksWentOn",
    "GatesPassed",
    "GatesFailed",
    "GatesAskedAgain",
    "GatesCouldNotRun",
    "ShortMendOpened",
    "MendWent",
    "StepRetryGranted",
    "StepSealed",
    "ProcessesEnded",
    "WorkStartLost",
  ],
  ladder: [
    "DiagnosisStarted",
    "StepDiagnosed",
    "DiagnosisFailed",
    "DiagnosisPostponed",
    "ReplanningStarted",
    "StreamReplanned",
    "ReplanningFailed",
    "ReplanningPostponed",
    "AnalystAsked",
    "AnalystSaidGoOn",
    "AnalystSaidReplan",
    "AnalystSaidEnd",
    "AnalystFailed",
    "AnalystPostponed",
    "AnalystAskedAtLadderEnd",
    "AnalystSaidGoOnAtLadderEnd",
    "AnalystSaidStopAtLadderEnd",
  ],
  change: [
    "ChangeAssessed",
    "ReviewPassed",
    "ReviewRejected",
    "ReviewFailed",
    "ReviewPostponed",
    "EntryGatesAwaited",
    "OwedRoundAwaited",
    "StreamRebased",
    "ClashJoined",
    "JoinedReviewAsked",
    "JoiningUndone",
    "StreamMerged",
    "ChangeRecorded",
    "TrunkAskedAgain",
    "TrunkPassed",
    "TrunkFailed",
    "TrunkUnread",
  ],
  steering: [
    "StreamStopping",
    "WorkStopped",
    "StreamParked",
    "StreamResumed",
    "StreamAuthorized",
    "AuthorizationHeld",
    "AfterReplaced",
    "UrgencySaid",
    "UrgencyTakenBack",
  ],
} as const;

const SCHEMAS_OF_EACH_FAMILY = {
  planning: planningEventSchemas,
  step: stepEventSchemas,
  ladder: ladderEventSchemas,
  change: changeEventSchemas,
  steering: steeringEventSchemas,
};

type Family = keyof typeof MEMBERS_OF_EACH_FAMILY;

const FAMILIES: readonly Family[] = ["planning", "step", "ladder", "change", "steering"];

function typesOfFamily(family: Family): string[] {
  return SCHEMAS_OF_EACH_FAMILY[family].map((option) => option.shape.type.value);
}

describe("the five families of events", () => {
  it("are together every event, and nothing else, at compile time", () => {
    expectTypeOf<
      PlanningEvent | StepEvent | LadderEvent | ChangeEvent | SteeringEvent
    >().toEqualTypeOf<StreamEvent>();
  });

  it("each hold the types of their list, at compile time", () => {
    expectTypeOf<PlanningEvent["type"]>().toEqualTypeOf<(typeof MEMBERS_OF_EACH_FAMILY.planning)[number]>();
    expectTypeOf<StepEvent["type"]>().toEqualTypeOf<(typeof MEMBERS_OF_EACH_FAMILY.step)[number]>();
    expectTypeOf<LadderEvent["type"]>().toEqualTypeOf<(typeof MEMBERS_OF_EACH_FAMILY.ladder)[number]>();
    expectTypeOf<ChangeEvent["type"]>().toEqualTypeOf<(typeof MEMBERS_OF_EACH_FAMILY.change)[number]>();
    expectTypeOf<SteeringEvent["type"]>().toEqualTypeOf<(typeof MEMBERS_OF_EACH_FAMILY.steering)[number]>();
  });

  it.each(FAMILIES)("hold exactly the listed types in the family %s", (family) => {
    expect(typesOfFamily(family).toSorted()).toEqual([...MEMBERS_OF_EACH_FAMILY[family]].toSorted());
  });

  it("put no type in two families", () => {
    const everyType = FAMILIES.flatMap(typesOfFamily);
    expect(new Set(everyType).size).toBe(everyType.length);
  });

  it("have together the types of the events that the log reads", () => {
    const everyType = FAMILIES.flatMap(typesOfFamily).toSorted();
    const typesRead = StreamEventSchema.options.map((option) => option.shape.type.value).toSorted();
    expect(everyType).toEqual(typesRead);
  });
});
