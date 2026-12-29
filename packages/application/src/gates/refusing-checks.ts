import { LINE_THAT_OPENS_REFUSED_LINES, MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { MARK_OF_CUT_START } from "./carry-out-gates.ts";
import { type GatheredLists, gatherRefusedLines, type RefusedLine } from "./refused-line-lists.ts";

export type RefusingCheck = {
  readonly name: string;
  readonly heading: string;
  readonly printed: string;
};

// why: with a larger one, more of the checks that refuse a large change, sixteen shards and the one that sums them up, would only be named; held by "names all seventeen checks when sixteen shards refused, the first fifteen with the end of what they printed"
export const LEAST_USEFUL_SHARE_CHARS = 200;

const MAX_HEADING_AMONG_SEVERAL_CHARS = 1_000;

// why: the longest sentence is cut first, so with too small a room the one that names the checks that did not end well would lose names beside seventeen that refused; held by "names all seventeen checks also before sentences that name the other checks of the workflow"
const MAX_SENTENCES_NAMING_CHECKS_CHARS = 600;

const HEADING_OF_REST_OF_FIRST = "What the check named first printed besides these lines:";

function findEqualShare(lengths: readonly number[], roomChars: number): number {
  let room = roomChars;
  let sharing = lengths.length;
  for (const length of [...lengths].sort((one, other) => one - other)) {
    const share = Math.floor(room / sharing);
    if (length > share) return share;
    room -= length;
    sharing -= 1;
  }
  return Number.POSITIVE_INFINITY;
}

function cutStartOfPrinted(printed: string, shareChars: number): string {
  if (printed.length <= shareChars) return printed;
  return `${MARK_OF_CUT_START}${printed.slice(MARK_OF_CUT_START.length - shareChars)}`;
}

function cutSentencesToTheirRoom(sentences: readonly string[]): string[] {
  const share = findEqualShare(
    sentences.map((sentence) => sentence.length),
    MAX_SENTENCES_NAMING_CHECKS_CHARS,
  );
  return sentences.map((sentence) => clipTo(sentence, share));
}

type Opening = { readonly lines: readonly string[]; readonly named: readonly string[] };

type DetailParts = {
  readonly opening: readonly string[];
  readonly told: readonly RefusingCheck[];
  readonly sentences: readonly string[];
};

const NO_OPENING: Opening = { lines: [], named: [] };

function composeDetail(
  { opening, told, sentences }: DetailParts,
  shareChars = Number.POSITIVE_INFINITY,
): string {
  const linesOfChecks = told.flatMap(({ heading, printed }) =>
    printed === "" ? [heading] : [heading, cutStartOfPrinted(printed, shareChars)],
  );
  return [...opening, ...linesOfChecks, ...sentences].join("\n");
}

function measureWithoutEnds(parts: DetailParts): number {
  const charsOfEnds = parts.told.reduce((sum, { printed }) => sum + printed.length, 0);
  return composeDetail(parts).length - charsOfEnds;
}

function cutHeadingAmongSeveral(heading: string): string {
  return clipTo(heading, MAX_HEADING_AMONG_SEVERAL_CHARS);
}

function tellFirstChecksWithEnds(
  opening: Opening,
  refusing: readonly RefusingCheck[],
  count: number,
  closing: readonly string[],
): { readonly shareChars: number; readonly detail: string } {
  const told = refusing.slice(0, count).map((check) => ({
    ...check,
    heading: cutHeadingAmongSeveral(check.heading),
  }));
  const namesOfRest = refusing
    .slice(count)
    .map(({ name }) => name)
    .filter((name) => !opening.named.includes(name));
  const sentenceOfRest =
    namesOfRest.length === 0 ? [] : [`These checks refused the work too: ${namesOfRest.join(", ")}.`];
  const sentences = cutSentencesToTheirRoom([...sentenceOfRest, ...closing]);
  const parts = { opening: opening.lines, told, sentences };
  const shareChars = findEqualShare(
    told.map(({ printed }) => printed.length),
    MAX_REMOTE_REFUSAL_DETAIL_CHARS - measureWithoutEnds(parts),
  );
  return { shareChars, detail: composeDetail(parts, shareChars) };
}

function tellEndsOfUsefulLength(
  opening: Opening,
  refusing: readonly RefusingCheck[],
  closing: readonly string[],
): string {
  let count = refusing.length;
  let telling = tellFirstChecksWithEnds(opening, refusing, count, closing);
  while (telling.shareChars < LEAST_USEFUL_SHARE_CHARS) {
    count -= 1;
    telling = tellFirstChecksWithEnds(opening, refusing, count, closing);
  }
  return telling.detail;
}

function nameChecksWhoseLinesFollow(names: readonly string[]): string[] {
  if (names.length === 0) return [];
  return [
    `These checks refused the work too, for lines that are told below, each once: ${names.join(", ")}.`,
  ];
}

function sayHowManyAreUntold(count: number): string {
  return `${count} refused ${count === 1 ? "line is" : "lines are"} not told here, for want of room.`;
}

function describeRefusedLine({ place, wrongs }: RefusedLine): string {
  return wrongs.length === 0 ? place : `${place} ${wrongs.join("; ")}`;
}

function describeFirstLinesWithinRoom(refused: readonly RefusedLine[], roomChars: number): string[] {
  let room = roomChars;
  return refused.map((line) => {
    const described = describeRefusedLine(line);
    room -= described.length - line.place.length;
    return room >= 0 ? described : line.place;
  });
}

function keepFirstPlacesWithinRoom(places: readonly string[], roomChars: number): string[] {
  let room = roomChars;
  return places.filter((place) => {
    room -= `${place}\n`.length;
    return room >= 0;
  });
}

function chooseEndsBesideRefusedLines(
  refusing: readonly RefusingCheck[],
  { checksWithLists, aroundListsOfFirst }: GatheredLists<RefusingCheck>,
): RefusingCheck[] {
  const [firstWithList, ...othersWithLists] = checksWithLists;
  const ends = refusing.map((check) =>
    check === firstWithList ? { ...check, printed: aroundListsOfFirst } : check,
  );
  return ends.flatMap((check, index) => {
    if (index === 0) return check.printed === "" ? [] : [{ ...check, heading: HEADING_OF_REST_OF_FIRST }];
    return othersWithLists.includes(check) ? [] : [check];
  });
}

function tellRefusedLinesBeforeEnds(
  refusing: readonly RefusingCheck[],
  gathered: GatheredLists<RefusingCheck>,
  closing: readonly string[],
): string {
  const { refused, checksWithLists } = gathered;
  const ends = chooseEndsBesideRefusedLines(refusing, gathered);
  const first = refusing.slice(0, 1);
  const headings = first.map(({ heading }) => heading);
  const names = nameChecksWhoseLinesFollow(
    checksWithLists.filter((check) => !first.includes(check)).map(({ name }) => name),
  );
  const whole = composeDetail({
    opening: [...headings, ...names, LINE_THAT_OPENS_REFUSED_LINES, ...refused.map(describeRefusedLine)],
    told: ends,
    sentences: closing,
  });
  if (whole.length <= MAX_REMOTE_REFUSAL_DETAIL_CHARS) return whole;

  const openWith = (lines: readonly string[]): Opening => ({
    lines: [
      ...headings.map(cutHeadingAmongSeveral),
      ...cutSentencesToTheirRoom(names),
      LINE_THAT_OPENS_REFUSED_LINES,
      ...lines,
    ],
    named: [...first, ...checksWithLists].map(({ name }) => name),
  });
  const places = refused.map(({ place }) => place);
  const withPlaces = tellEndsOfUsefulLength(openWith(places), ends, closing);
  const roomChars = MAX_REMOTE_REFUSAL_DETAIL_CHARS - withPlaces.length;
  if (roomChars >= 0) {
    return tellEndsOfUsefulLength(openWith(describeFirstLinesWithinRoom(refused, roomChars)), ends, closing);
  }
  const tellWithoutEnds = (lines: readonly string[]) =>
    tellFirstChecksWithEnds(openWith(lines), ends, 0, closing).detail;
  const charsWithoutPlaces = tellWithoutEnds([sayHowManyAreUntold(places.length)]).length;
  const kept = keepFirstPlacesWithinRoom(places, MAX_REMOTE_REFUSAL_DETAIL_CHARS - charsWithoutPlaces);
  return tellWithoutEnds([...kept, sayHowManyAreUntold(places.length - kept.length)]);
}

export function shareDetailAmongRefusingChecks(
  checks: readonly RefusingCheck[],
  closing: readonly string[],
): string {
  const refusing = checks.map((check) => ({ ...check, printed: replaceLinesThatHoldKeys(check.printed) }));
  const gathered = gatherRefusedLines(refusing);
  if (gathered !== undefined) return tellRefusedLinesBeforeEnds(refusing, gathered, closing);
  const whole = composeDetail({ opening: [], told: refusing, sentences: closing });
  if (refusing.length === 1 || whole.length <= MAX_REMOTE_REFUSAL_DETAIL_CHARS) return whole;
  return tellEndsOfUsefulLength(NO_OPENING, refusing, closing);
}
