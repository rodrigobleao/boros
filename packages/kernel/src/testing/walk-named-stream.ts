import { StreamIdSchema } from "../shared/ids.ts";
import { EndingShortOfTrunkSchema, type StreamCommand } from "../work/commands.ts";

const FIRST_NAMED_BY_THE_WALKED = StreamIdSchema.parse("named-by-the-walked");
const SECOND_NAMED_BY_THE_WALKED = StreamIdSchema.parse("also-named-by-the-walked");
const ENDINGS_SHORT_OF_TRUNK = EndingShortOfTrunkSchema.options;

export function endOfNamedStreamAt(turn: number): StreamCommand {
  const how = ENDINGS_SHORT_OF_TRUNK[turn % ENDINGS_SHORT_OF_TRUNK.length] ?? "parked";
  const isOfTheFirst = Math.floor(turn / ENDINGS_SHORT_OF_TRUNK.length) % 2 === 0;
  const cameAfter = isOfTheFirst ? FIRST_NAMED_BY_THE_WALKED : SECOND_NAMED_BY_THE_WALKED;
  return { type: "AfterEnded", cameAfter, how };
}
