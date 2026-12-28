import type { Feedback, Instant } from "@boros/kernel";
import { stateOf } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";
import { writeFact } from "./evidence-fact.ts";
import { MAX_FACT_CHARS, said } from "./evidence-room.ts";

/** How far a stream climbed the ladder, as one kind of the facts of what boros measured tells it. */

type History = readonly StoredEvent[];

/** A contender is named by its place in the policy as a person counts it, from one: the events count from zero. */
const FIRST_CONTENDER_NUMBER = 1;

/** The rungs above its own attempts that one stream reached in the window, and what they gave. A rung not reached is left out. */
type Climb = {
  /** Whether a diagnosis was asked, and the cause that the last one made found. */
  diagnosed?: boolean;
  cause?: string;
  rescued?: boolean;
  /** The last contender that a step was handed to, counted from zero in the policy. */
  contender?: number | undefined;
  /** Whether a new plan was asked, and whether one came back. */
  replanned?: boolean;
  planned?: boolean;
};

/** Where a stream is now, in words, and why when it is parked. */
export function whereIs(history: History): string {
  const state = stateOf(history);
  return state.status === "parked" ? `parked, ${state.reason}` : state.status;
}

function leaveOutNewPlansOfAnalyst(history: History): History {
  let lastAskedFor: Feedback["kind"] | undefined;
  return history.filter(({ body }) => {
    if (body.type === "ReplanningStarted") lastAskedFor = body.feedback.kind;
    const isOfNewPlan = body.type === "ReplanningStarted" || body.type === "StreamReplanned";
    return !isOfNewPlan || lastAskedFor !== "asked_by_analyst";
  });
}

/** The rungs that the events of one stream tell of, in the order of time. */
function climbOf(events: History): Climb {
  const climb: Climb = {};
  for (const { body } of events) {
    switch (body.type) {
      case "DiagnosisStarted":
        climb.diagnosed = true;
        break;
      case "StepDiagnosed":
        climb.cause = body.cause;
        break;
      case "StepRetryGranted":
        climb.rescued ||= body.rescue;
        climb.contender = body.contender ?? climb.contender;
        break;
      case "ReplanningStarted":
        climb.replanned = true;
        break;
      case "StreamReplanned":
        climb.planned = true;
        break;
      default:
    }
  }
  return climb;
}

/** Each rung that a stream reached, once and in the order of the ladder, in words, with the cause as it is given. */
function rungsOf(climb: Climb, cause: string): string[] {
  const found = climb.cause === undefined ? ", with no answer" : `: ${cause}`;
  const { contender } = climb;
  return [
    ...(climb.diagnosed ? [`diagnosed${found}`] : []),
    ...(climb.rescued ? ["handed to the rescue"] : []),
    ...(contender === undefined ? [] : [`handed to contender ${contender + FIRST_CONTENDER_NUMBER}`]),
    ...(climb.replanned ? [climb.planned ? "planned again" : "planned again, with no plan back"] : []),
  ];
}

/**
 * The streams that climbed the ladder above their own attempts in the window, each with the fact
 * that tells how far it went and how it ended. A stream that climbed nothing is not among them.
 */
export function climbedIn(histories: readonly History[], since: Instant): ReadonlyMap<string, string> {
  return new Map(
    histories.flatMap((history): [string, string][] => {
      const ofLadder = leaveOutNewPlansOfAnalyst(history);
      const climb = climbOf(ofLadder.filter(({ meta }) => meta.occurredAt >= since));
      const bare = rungsOf(climb, "");
      if (bare.length === 0) return [];
      // A stream that reached a rung has events, so its first one names it.
      const stream = `${history[0]?.meta.stream}`;
      const key = `ladder: ${stream}`;
      const sayRungsAndEnding = (rungs: readonly string[]) =>
        `was ${rungs.join(", then ")}, and is ${whereIs(history)}`;
      // Only the cause is cut to fit, so that the line still says how the stream ended. With the
      // longest id and every rung, the rest of the line leaves the cause some eighty characters.
      const room = MAX_FACT_CHARS - writeFact(key, sayRungsAndEnding(bare)).length;
      // The cause ends a clause of the line, which goes on after it: a period of its own would end the line there.
      const cause = said(climb.cause ?? "", room).replace(/\.$/, "");
      return [[stream, writeFact(key, sayRungsAndEnding(rungsOf(climb, cause)))]];
    }),
  );
}
