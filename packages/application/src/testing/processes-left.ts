import { EffectIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { TROUBLE_SUBJECT_OF_PROCESSES_LEFT } from "../installation/processes-left.ts";
import type { StoredEvent, Work } from "../ports.ts";
import type { FakeWorld } from "./world.ts";

export type ProcessesEnded = Extract<StoredEvent["body"], { type: "ProcessesEnded" }>;

export const ABOUT_ALL_ENDED_WORK = `${TROUBLE_SUBJECT_OF_PROCESSES_LEFT} all the work that ended`;

export function workNamed(kind: Work["kind"], stream: StreamId | string, id: string): Work {
  return { kind, ref: { stream: StreamIdSchema.parse(stream), id: EffectIdSchema.parse(id) } };
}

export function endedAfter({ kind, ref }: Work, count: number): ProcessesEnded {
  return { type: "ProcessesEnded", work: kind, effect: ref.id, count };
}

export function processesEndedIn(history: readonly StoredEvent[]): ProcessesEnded[] {
  return history.flatMap(({ body }) => (body.type === "ProcessesEnded" ? [body] : []));
}

type WorkStartLost = Extract<StoredEvent["body"], { type: "WorkStartLost" }>;

export function startsLostIn(history: readonly StoredEvent[]): WorkStartLost[] {
  return history.flatMap(({ body }) => (body.type === "WorkStartLost" ? [body] : []));
}

export function bodiesWithoutProcessesEnded(history: readonly StoredEvent[]): StoredEvent["body"][] {
  return history.map(({ body }) => body).filter(({ type }) => type !== "ProcessesEnded");
}

export function leaveProcessesFromEachStart(world: FakeWorld): ProcessesEnded[] {
  const left: ProcessesEnded[] = [];
  const leaveAfter = (work: Work) => {
    const count = left.length + 1;
    left.push(endedAfter(work, count));
    world.processesLeft.leave(work, count);
  };
  const start = world.start.bind(world);
  const runRound = world.runRound.bind(world);
  world.start = (request) => {
    leaveAfter({ kind: "run", ref: request.run });
    return start(request);
  };
  world.runRound = (request) => {
    leaveAfter({ kind: "gates", ref: request.ref });
    return runRound(request);
  };
  return left;
}
