import { oneLine, type StoredEvent } from "@boros/application";
import type { Actor } from "@boros/kernel";
import { shortCommitShown, whoOf } from "./history-words.ts";

type Body = StoredEvent["body"];

export type OrderEvent = Extract<
  Body,
  {
    type:
      | "StreamStopping"
      | "WorkStopped"
      | "StreamParked"
      | "StreamResumed"
      | "StreamAuthorized"
      | "AfterReplaced"
      | "UrgencySaid"
      | "UrgencyTakenBack";
  }
>;

/**
 * What comes before the parking that ends work a cancel stopped. That parking follows the last word of
 * the work, not an order, so it names nobody: the order is on the line of the stop.
 */
const END_OF_STOPPED_WORK: ReadonlySet<Body["type"]> = new Set(["StreamStopping", "WorkStopped"]);

/** Who parked a stream, when an order did: a cancel of a stream that was not at work. */
function parkedBy(event: Extract<Body, { type: "StreamParked" }>, actor: Actor, before?: Body): string {
  if (event.reason !== "cancelled") return "";
  if (before !== undefined && END_OF_STOPPED_WORK.has(before.type)) return "";
  return ` by ${whoOf(actor)}`;
}

function describeNewVersionBehindResume({ newVersion }: Extract<Body, { type: "StreamResumed" }>): string {
  if (newVersion === undefined) return "";
  const { borosCommit, part } = newVersion;
  return ` because of its new version at ${shortCommitShown(borosCommit)}, after a stop whose cause was the ${part.kind} ${oneLine(part.name)}`;
}

/**
 * What an event of an order says, and who gave the order: the owner, a service, or boros when it
 * took a stream up again by itself. The event before it tells a parking that ends stopped work.
 */
export function saidOfOrder(event: OrderEvent, actor: Actor, before?: Body): string {
  switch (event.type) {
    case "StreamStopping":
      return `stream stopping by ${whoOf(actor)}: ${oneLine(event.why)}`;
    case "WorkStopped":
      return "work stopped";
    case "StreamParked":
      return `stream parked, ${event.reason}${parkedBy(event, actor, before)}: ${oneLine(event.detail)}`;
    case "StreamResumed":
      return `stream resumed by ${whoOf(actor)}${describeNewVersionBehindResume(event)}`;
    case "StreamAuthorized":
      return `stream authorized by ${whoOf(actor)} at ${shortCommitShown(event.head)}`;
    case "AfterReplaced":
      return `stream told by ${whoOf(actor)} to come after ${event.replacement} in place of ${event.replaced}`;
    case "UrgencySaid":
      return `stream said to be urgent by ${whoOf(actor)}`;
    case "UrgencyTakenBack":
      return `stream said to be no longer urgent by ${whoOf(actor)}`;
  }
}
