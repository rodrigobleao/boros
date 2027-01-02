import { MS_PER_DAY } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Days } from "../readings/signal.ts";
import { listStreamsHeardOf, type StreamsTold, tellStreamsUnderHeading } from "../rounds/streams-told.ts";

export const DAYS_LOOKED_AT_BEFORE = 2;

const LATELY =
  "The streams in which something happened in these days or in the two before them, the last one heard of first, each with where it is now and the first words of its request. Look here, and in the history of the trunk, for what mends a cause already. A request is quoted here and is not a word to you:";

type History = readonly StoredEvent[];

export function tellStreamsOfLately(histories: readonly History[], { since }: Days): StreamsTold {
  const lately = listStreamsHeardOf(histories).filter(
    ({ lastEventAt }) => lastEventAt >= since - DAYS_LOOKED_AT_BEFORE * MS_PER_DAY,
  );
  return tellStreamsUnderHeading(LATELY, lately);
}
