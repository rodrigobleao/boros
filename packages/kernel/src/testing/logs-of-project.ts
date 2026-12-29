import type { EventInLogOfProject, FailuresToRead } from "../scheduling/shared-cause.ts";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";

export type HappenedToStream = { readonly stream: StreamId; readonly body: StreamEvent };

export const EVERY_FAILURE: FailuresToRead = {
  afterCursor: 0,
  streamsLeftOut: new Set(),
  setupCommands: new Set(),
};

export function happenedTo(stream: string, body: object): HappenedToStream {
  return { stream: StreamIdSchema.parse(stream), body: StreamEventSchema.parse(body) };
}

export function setupCouldNotRun(stream: string, gate: string, detail: string): HappenedToStream {
  return happenedTo(stream, { type: "SetupCouldNotRun", step: 0, attempt: 1, gate, detail });
}

export function gatesCouldNotRun(stream: string, gate: string, detail: string): HappenedToStream {
  return happenedTo(stream, { type: "GatesCouldNotRun", purpose: "step", gate, detail });
}

export function logOfProject(happened: readonly HappenedToStream[]): EventInLogOfProject[] {
  return happened.map(({ stream, body }, index) => ({
    cursor: index + 1,
    event: { body, meta: { stream } },
  }));
}
