import type { EventMeta } from "../envelope/event.ts";
import type { CommitId } from "../plan/plan.ts";
import type { StreamId } from "../shared/ids.ts";
import type { StreamEvent } from "../state/events.ts";

type EventOfStream = {
  readonly body: StreamEvent;
  readonly meta: Pick<EventMeta, "stream">;
};

export type RemoteRefusal = {
  readonly stream: StreamId;
  readonly gate: string;
  readonly trunkUnder: CommitId;
};

function readRemoteRefusal({ body, meta }: EventOfStream): RemoteRefusal | undefined {
  switch (body.type) {
    case "GatesFailed":
    case "GatesAskedAgain": {
      const { gate, trunkUnder } = body;
      return trunkUnder === undefined ? undefined : { stream: meta.stream, gate, trunkUnder };
    }
  }
  return undefined;
}

function isPassOnTrunk({ body }: EventOfStream, trunk: CommitId): boolean {
  return body.type === "GatesPassed" && body.trunkUnder === trunk;
}

export function isTrunkSuspected(
  logOfProject: readonly EventOfStream[],
  { stream, gate, trunkUnder }: RemoteRefusal,
): boolean {
  const before = logOfProject.findLastIndex((event) => readRemoteRefusal(event)?.gate === gate);
  const [refused, ...since] = before < 0 ? [] : logOfProject.slice(before);
  const earlier = refused && readRemoteRefusal(refused);
  if (earlier === undefined || earlier.stream === stream || earlier.trunkUnder !== trunkUnder) return false;
  return !since.some((event) => isPassOnTrunk(event, trunkUnder));
}
