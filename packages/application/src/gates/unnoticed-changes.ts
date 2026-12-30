import {
  MAX_GATE_NAME_CHARS,
  type UnnoticedChanges,
  UnnoticedChangesSchema,
  WORDS_OF_EXCUSE_BEYOND_LIMIT,
  WORDS_OF_EXCUSE_WITHOUT_KIND,
  WORDS_OF_LINES_LEFT_OUT,
} from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import type { ProjectConfig } from "../project/project.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import {
  type OutputParts,
  type PlacedText,
  partListsFromRest,
  readPlacedText,
} from "./refused-line-lists.ts";
import { isCheckCoveredByCertainName } from "./remote-checks.ts";

export type RefusalByChecks = {
  readonly refusing: readonly { readonly name: string; readonly printedLists: string }[];
  readonly didEveryOtherCheckPass: boolean;
};

const BETWEEN_WRONGS_OF_LINE = "; ";
const UNREADABLE: UnnoticedChanges = { kind: "unreadable" };

function isListIncomplete({ listed, around, isListBrokenByKey }: OutputParts): boolean {
  const saysLinesWereLeftOut = around.some(
    (line) => readPlacedText(line) === undefined && line.includes(WORDS_OF_LINES_LEFT_OUT),
  );
  return listed.length === 0 || isListBrokenByKey || saysLinesWereLeftOut;
}

function canTestMendLine({ wrong }: PlacedText): boolean {
  return (
    wrong !== "" &&
    !wrong.includes(WORDS_OF_EXCUSE_WITHOUT_KIND) &&
    !wrong.includes(WORDS_OF_EXCUSE_BEYOND_LIMIT)
  );
}

function joinWrongsOfPlace(place: string, listed: readonly PlacedText[]) {
  const numberStart = place.lastIndexOf(":") + 1;
  const wrongs = new Set(listed.map(({ wrong }) => wrong));
  return {
    path: place.slice(0, numberStart - 1),
    line: Number(place.slice(numberStart)),
    wrong: [...wrongs].join(BETWEEN_WRONGS_OF_LINE),
  };
}

function readUnnoticedChanges(outputs: readonly OutputParts[]): UnnoticedChanges {
  if (outputs.some(isListIncomplete)) return UNREADABLE;
  const listed = outputs.flatMap((output) => output.listed);
  const listedAtEachPlace = Map.groupBy(listed, ({ place }) => place);
  const tooMany = UnnoticedChangesSchema.safeParse({ kind: "too_many_lines", count: listedAtEachPlace.size });
  if (tooMany.success) return tooMany.data;
  if (!listed.every(canTestMendLine)) return UNREADABLE;
  const lines = [...listedAtEachPlace].map(([place, there]) => joinWrongsOfPlace(place, there));
  // why: a path or a wrong change longer than the log holds would make a refusal that is never recorded; held by "cannot be read when the log does not hold a line as it was told"
  return UnnoticedChangesSchema.safeParse({ kind: "lines", lines }).data ?? UNREADABLE;
}

export function tellUnnoticedChanges(
  checks: Pick<NonNullable<ProjectConfig["checks"]>, "wrongChanges"> | undefined,
  { refusing, didEveryOtherCheckPass }: RefusalByChecks,
): { readonly unnoticedChanges?: UnnoticedChanges } {
  const wrongChanges = checks?.wrongChanges;
  if (wrongChanges === undefined) return {};
  const making = refusing.filter(({ name }) =>
    isCheckCoveredByCertainName(clipTo(name, MAX_GATE_NAME_CHARS), wrongChanges.name),
  );
  if (making.length === 0) return {};
  if (making.length < refusing.length || !didEveryOtherCheckPass)
    return { unnoticedChanges: { kind: "not_alone" } };
  const outputs = making.map(({ printedLists }) => partListsFromRest(replaceLinesThatHoldKeys(printedLists)));
  return { unnoticedChanges: readUnnoticedChanges(outputs) };
}
