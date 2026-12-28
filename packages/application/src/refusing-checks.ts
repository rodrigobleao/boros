import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { MARK_OF_CUT_START } from "./carry-out-gates.ts";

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

function composeDetail(
  told: readonly RefusingCheck[],
  sentences: readonly string[],
  shareChars = Number.POSITIVE_INFINITY,
): string {
  const linesOfChecks = told.flatMap(({ heading, printed }) =>
    printed === "" ? [heading] : [heading, cutStartOfPrinted(printed, shareChars)],
  );
  return [...linesOfChecks, ...sentences].join("\n");
}

function measureWithoutEnds(told: readonly RefusingCheck[], sentences: readonly string[]): number {
  const charsOfEnds = told.reduce((sum, { printed }) => sum + printed.length, 0);
  return composeDetail(told, sentences).length - charsOfEnds;
}

function tellFirstChecksWithEnds(
  refusing: readonly RefusingCheck[],
  count: number,
  closing: readonly string[],
): { readonly shareChars: number; readonly detail: string } {
  const told = refusing.slice(0, count).map((check) => ({
    ...check,
    heading: clipTo(check.heading, MAX_HEADING_AMONG_SEVERAL_CHARS),
  }));
  const namesOfRest = refusing.slice(count).map(({ name }) => name);
  const sentenceOfRest =
    namesOfRest.length === 0 ? [] : [`These checks refused the work too: ${namesOfRest.join(", ")}.`];
  const sentences = cutSentencesToTheirRoom([...sentenceOfRest, ...closing]);
  const shareChars = findEqualShare(
    told.map(({ printed }) => printed.length),
    MAX_REMOTE_REFUSAL_DETAIL_CHARS - measureWithoutEnds(told, sentences),
  );
  return { shareChars, detail: composeDetail(told, sentences, shareChars) };
}

export function shareDetailAmongRefusingChecks(
  refusing: readonly RefusingCheck[],
  closing: readonly string[],
): string {
  const whole = composeDetail(refusing, closing);
  if (refusing.length === 1 || whole.length <= MAX_REMOTE_REFUSAL_DETAIL_CHARS) return whole;
  let count = refusing.length;
  let telling = tellFirstChecksWithEnds(refusing, count, closing);
  while (telling.shareChars < LEAST_USEFUL_SHARE_CHARS) {
    count -= 1;
    telling = tellFirstChecksWithEnds(refusing, count, closing);
  }
  return telling.detail;
}
