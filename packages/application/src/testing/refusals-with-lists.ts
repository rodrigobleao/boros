import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import type { RefusingCheck } from "../gates/refusing-checks.ts";

export const OPENING_OF_LIST = "The mutation gate refused these lines of the change:";

export const OPENING_OF_REST_OF_FIRST = "What the check named first printed besides these lines:";

export const joinLines = (...lines: readonly string[]) => lines.join("\n");

export const checkThatPrinted = (name: string, ...printed: readonly string[]): RefusingCheck => ({
  name,
  heading: `The check ${name} refused.`,
  printed: joinLines(...printed),
});

export const sentenceNamingOthersWithLists = (names: string) =>
  `These checks refused the work too, for lines that are told below, each once: ${names}.`;

export const countRoomLeftBeside = (...lines: readonly string[]) =>
  MAX_REMOTE_REFUSAL_DETAIL_CHARS - joinLines(...lines).length;
