import type { StreamId } from "@boros/kernel";
import { refusalsNotRepeated } from "../log/events-left-out.ts";
import type { StoredEvent } from "../ports.ts";

type Changed = Map<string, { times: number; streams: Set<StreamId>; first: number }>;

export function listChecksThatChangedTheirMind(
  histories: readonly (readonly StoredEvent[])[],
  inWindow: (event: StoredEvent) => boolean,
) {
  const changed: Changed = new Map();
  for (const history of histories) {
    for (const { body, meta } of refusalsNotRepeated(history).filter(inWindow)) {
      const entry = changed.get(body.gate) ?? { times: 0, streams: new Set(), first: meta.occurredAt };
      entry.times += 1;
      entry.streams.add(meta.stream);
      changed.set(body.gate, entry);
    }
  }
  return [...changed.entries()]
    .sort(([, a], [, b]) => a.first - b.first)
    .map(([gate, entry]) => ({ gate, times: entry.times, streams: [...entry.streams] }));
}
