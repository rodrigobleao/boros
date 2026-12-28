import {
  ActorSchema,
  CommandIdSchema,
  EffectIdSchema,
  EventIdSchema,
  InstantSchema,
  NO_USAGE,
  type RunUsage,
  SequenceSchema,
  StreamEventSchema,
  StreamIdSchema,
} from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Look } from "../reports/look.ts";
import { TEST_PROJECT } from "./projects.ts";

/**
 * An event of a stream as the store keeps it, made by hand for what depends on its instant, its
 * size or its number, which no work of a test would give. The system is behind it when the test says so.
 */
export function stored(
  stream: string,
  sequence: number,
  occurredAt: number,
  body: unknown,
  system = false,
): StoredEvent {
  return {
    meta: {
      id: EventIdSchema.parse(`event-${stream}-${sequence}`),
      organization: TEST_PROJECT.organization,
      project: TEST_PROJECT.id,
      actor: ActorSchema.parse(system ? { kind: "system" } : { kind: "person", id: "ana" }),
      stream: StreamIdSchema.parse(stream),
      sequence: SequenceSchema.parse(sequence),
      causedBy: CommandIdSchema.parse(`command-${stream}`),
      occurredAt: InstantSchema.parse(occurredAt),
    },
    body: StreamEventSchema.parse(body),
  };
}

/** The events of one stream, in order, each at its instant. */
export function historyOfBodies(
  stream: string,
  bodies: readonly (readonly [number, unknown])[],
): StoredEvent[] {
  return bodies.map(([occurredAt, body], index) => stored(stream, index + 1, occurredAt, body));
}

/**
 * A run of a look at the test project as the store keeps it, made by hand: recorded at an instant,
 * with what it consumed and the streams it opened.
 */
export function lookAt(
  run: string,
  recordedAt: number,
  usage: RunUsage,
  opened: readonly string[] = [],
): Look {
  return {
    run: EffectIdSchema.parse(run),
    organization: TEST_PROJECT.organization,
    project: TEST_PROJECT.id,
    recordedAt: InstantSchema.parse(recordedAt),
    usage,
    ending: "answered",
    opened: opened.map((stream) => StreamIdSchema.parse(stream)),
  };
}

/** What events say, for a history made by hand: each one is the least that its kind of event holds. */

export const opened = { type: "StreamOpened", intent: "Sell books" };
export const steps = [{ title: "Add the model", instructions: "Write it." }];
export const planned = (assumptions: string[] = []) => ({
  type: "StreamPlanned",
  intent: "Sell books",
  plan: steps,
  assumptions,
});
export const parked = (detail: string, reason = "attempts_exhausted") => ({
  type: "StreamParked",
  reason,
  detail,
});
export const refused = (gate: string, detail = "no") => ({
  type: "GatesFailed",
  purpose: "step",
  gate,
  detail,
});
export const failed = { type: "RunFailed", step: 0, attempt: 1, usage: NO_USAGE, why: "It gave up." };
export const rejected = (path: string) => ({
  type: "ReviewRejected",
  round: 1,
  usage: NO_USAGE,
  findings: [{ path, problem: "It is wrong.", evidence: "The test fails." }],
});
export const passed = { type: "ReviewPassed", round: 1, usage: NO_USAGE };
export const rescued = {
  type: "StepRetryGranted",
  step: 0,
  attempt: 1,
  feedback: { kind: "gate_failed", gate: "tests", detail: "no" },
  rescue: true,
};
