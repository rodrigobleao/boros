export const CUT_START_MARK = "[the start of the output is not shown]";
export const CUT_MIDDLE_MARK = "[what came between is not shown]";

export const REMOTE_REFUSAL_WORDS = {
  beforeCheckName: "The check ",
  beforeConclusion: " at the remote ended as ",
  lineBeforeOutput: "The end of what it printed:",
  beforeAnnotation: "GitHub says of it: ",
  beforeOthersThatRefused: "These checks refused the work too: ",
  beforeOthersThatEndedBadly: "These checks did not end well either: ",
} as const;

const STARTS_OF_ADDED_LINES_LAST_FIRST = [
  REMOTE_REFUSAL_WORDS.beforeOthersThatEndedBadly,
  REMOTE_REFUSAL_WORDS.beforeOthersThatRefused,
  REMOTE_REFUSAL_WORDS.beforeAnnotation,
];

const EXIT_LINE_OF_FORGE_AT_END = /(^|\n)##\[error\]Process completed with exit code -?\d+\.$/;

function isHeadingOfRemoteCheck(line: string): boolean {
  const { beforeCheckName, beforeConclusion } = REMOTE_REFUSAL_WORDS;
  return line.startsWith(beforeCheckName) && line.includes(beforeConclusion);
}

function linesAfterHeading(lines: readonly string[]): readonly string[] {
  const [first = "", second, ...rest] = lines;
  if (second === CUT_MIDDLE_MARK) return rest;
  if (second === REMOTE_REFUSAL_WORDS.lineBeforeOutput && isHeadingOfRemoteCheck(first)) return rest;
  if (first !== CUT_START_MARK) return [];
  const [lineAfterRestOfHeading, ...output] = rest;
  return lineAfterRestOfHeading === REMOTE_REFUSAL_WORDS.lineBeforeOutput ? output : lines.slice(1);
}

function dropLinesAddedAfterOutput(lines: readonly string[]): readonly string[] {
  return STARTS_OF_ADDED_LINES_LAST_FIRST.reduce(
    (left, start) => (left.at(-1)?.startsWith(start) ? left.slice(0, -1) : left),
    lines,
  );
}

export function readOutputInRefusalDetail(detail: string): string {
  const printed = dropLinesAddedAfterOutput(linesAfterHeading(detail.split("\n")));
  return printed.join("\n").trimEnd().replace(EXIT_LINE_OF_FORGE_AT_END, "");
}
