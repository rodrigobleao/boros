import { ID_MAX_CHARS, type StreamId, StreamIdSchema } from "../shared/ids.ts";
import { FIRST_PART, type NamesOfParts } from "./part.ts";

export type StreamNames = {
  readonly ownStream: StreamId;
  readonly existingStreams: ReadonlySet<StreamId>;
};

const FIRST_SET_OF_NAMES = 1;

function nameSetOfParts(ownStream: StreamId, parts: number, set: number): NamesOfParts {
  const beforeNumber = set === FIRST_SET_OF_NAMES ? "-" : `-${set}-`;
  const endings = Array.from({ length: parts }, (_, index) => `${beforeNumber}${FIRST_PART + index}`);
  const longestEndingChars = Math.max(...endings.map((ending) => ending.length));
  const start = ownStream.slice(0, ID_MAX_CHARS - longestEndingChars);
  return endings.map((ending) => StreamIdSchema.parse(`${start}${ending}`));
}

export function chooseFreeNamesOfParts(
  { ownStream, existingStreams }: StreamNames,
  parts: number,
): NamesOfParts {
  const isFree = (name: StreamId) => name !== ownStream && !existingStreams.has(name);
  for (let set = FIRST_SET_OF_NAMES; ; set += 1) {
    const names = nameSetOfParts(ownStream, parts, set);
    if (names.every(isFree)) return names;
  }
}
