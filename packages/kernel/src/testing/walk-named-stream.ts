import { StreamIdSchema } from "../shared/ids.ts";
import { EndingShortOfTrunkSchema, type StreamCommand } from "../state/commands.ts";
import { isParkedAsAfterEnded, type StreamState } from "../state/state.ts";
import { outsideTryWhileParked } from "./walk-outside-tries.ts";

const FIRST_NAMED_BY_THE_WALKED = StreamIdSchema.parse("named-by-the-walked");
const SECOND_NAMED_BY_THE_WALKED = StreamIdSchema.parse("also-named-by-the-walked");
const ROOT_BEHIND_THE_NAMED = StreamIdSchema.parse("behind-the-named");
const ASKED_AGAIN_UNDER_A_NEW_NAME = StreamIdSchema.parse("asked-again-for-the-walked");
const ENDINGS_SHORT_OF_TRUNK = EndingShortOfTrunkSchema.options;

export function endOfNamedStreamAt(turn: number): StreamCommand {
  const how = ENDINGS_SHORT_OF_TRUNK[turn % ENDINGS_SHORT_OF_TRUNK.length] ?? "parked";
  const roundOfEndings = Math.floor(turn / ENDINGS_SHORT_OF_TRUNK.length);
  const isOfTheFirst = roundOfEndings % 2 === 0;
  const cameAfter = isOfTheFirst ? FIRST_NAMED_BY_THE_WALKED : SECOND_NAMED_BY_THE_WALKED;
  const isParkedBehindAnother = Math.floor(roundOfEndings / 2) % 2 === 1;
  if (!isParkedBehindAnother) return { type: "AfterEnded", cameAfter, how };
  return { type: "AfterEnded", cameAfter, how: "parked", chainRoot: { id: ROOT_BEHIND_THE_NAMED, how } };
}

export const replaceNamedStream: StreamCommand = {
  type: "ReplaceAfter",
  replaced: FIRST_NAMED_BY_THE_WALKED,
  replacement: ASKED_AGAIN_UNDER_A_NEW_NAME,
};

export function toldWhileParked(parked: StreamState, turn: number): StreamCommand[] {
  if (isParkedAsAfterEnded(parked)) return [endOfNamedStreamAt(turn), replaceNamedStream];
  return outsideTryWhileParked(parked, turn);
}
