import type { EventMeta, StreamEvent } from "@boros/kernel";

export type StoredEvent = {
  readonly meta: EventMeta;
  readonly body: StreamEvent;
};
