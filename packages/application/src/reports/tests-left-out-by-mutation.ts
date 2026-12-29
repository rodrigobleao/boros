const WORDS_BETWEEN_COUNT_AND_NAMES = [
  "test file fails with the code as it is, and could notice nothing:",
  "test files fail with the code as it is, and could notice nothing:",
  "test file was not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out:",
  "test files were not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out:",
];

const HEADINGS_ABOVE_NAMES = [
  "These test files fail with the code as it is. They were left out, and can notice nothing:",
  "These test files cannot pass inside a run. They were not run here, and the forge runs them:",
];

const START_OF_CLOSING_SENTENCE = new RegExp(`^\\d+ (?:${WORDS_BETWEEN_COUNT_AND_NAMES.join("|")})`);
const LINE_OF_NAMES = /^ ?(?:[^\s,]|, ?)+$/;
const WHOLE_NAME_OR_DOTS_AT_END = /\.(?:[cm]?[jt]sx?|\.\.)$/;

type PlaceOfNames = "in a sentence" | "under a heading" | undefined;

function findPlaceOfLeftOutNames(line: string, lineBefore: string, placeBefore: PlaceOfNames): PlaceOfNames {
  if (START_OF_CLOSING_SENTENCE.test(line)) return "in a sentence";
  if (HEADINGS_ABOVE_NAMES.includes(line)) return "under a heading";
  if (!LINE_OF_NAMES.test(line)) return undefined;
  const isRestOfWrappedLine = line.includes(",") || !WHOLE_NAME_OR_DOTS_AT_END.test(lineBefore);
  const doNamesGoOn =
    placeBefore === "under a heading" || (placeBefore === "in a sentence" && isRestOfWrappedLine);
  return doNamesGoOn ? placeBefore : undefined;
}

export function dropTestsLeftOutByMutation(printed: string): string {
  const kept: string[] = [];
  let place: PlaceOfNames;
  let lineBefore = "";
  for (const line of printed.split(/\r?\n/)) {
    place = findPlaceOfLeftOutNames(line, lineBefore, place);
    if (place === undefined) kept.push(line);
    lineBefore = line;
  }
  return kept.join("\n");
}
