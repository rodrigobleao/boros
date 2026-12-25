import { StreamIdSchema } from "../shared/ids.ts";
import { EndingShortOfTrunkSchema, type StreamCommand } from "../work/commands.ts";

const NAMED_BY_THE_WALKED = StreamIdSchema.parse("named-by-the-walked");
const ENDINGS_SHORT_OF_TRUNK = EndingShortOfTrunkSchema.options;

export function endOfNamedStreamAt(turn: number): StreamCommand {
  const how = ENDINGS_SHORT_OF_TRUNK[turn % ENDINGS_SHORT_OF_TRUNK.length] ?? "parked";
  return { type: "AfterEnded", cameAfter: NAMED_BY_THE_WALKED, how };
}
