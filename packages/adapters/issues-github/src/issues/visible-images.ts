const MARKDOWN_IMAGE_START = "![";

const MARKDOWN_ESCAPE_LINE_END_OR_PAIRED_MARK = /\\[\s\S]|\n|[[\]()]/g;

const MARKDOWN_BLANK_LINE_AFTER_LINE_END = /[ \t]*\r?(?:\n|$)/y;

const MARKDOWN_LINK_LABEL_UP_TO_A_BRACKET = /(?:[^[\]\\]|\\[\s\S])+/y;

const MARKDOWN_LINK_REFERENCE_DEFINITION = /^ {0,3}\[(?<label>(?:[^[\]\\]|\\[\s\S])+)\]:/gm;

const WHITESPACE_RUN = /\s+/g;

type Closes = ReadonlyMap<number, number>;

type Pairs = {
  readonly brackets: Closes;
  readonly parentheses: Closes;
  readonly labels: ReadonlySet<string>;
};

function isBlankLineAfter(text: string, lineEnd: number): boolean {
  MARKDOWN_BLANK_LINE_AFTER_LINE_END.lastIndex = lineEnd + 1;
  return MARKDOWN_BLANK_LINE_AFTER_LINE_END.test(text);
}

function closesOfEachOpening(text: string, opening: string, closing: string): Closes {
  const closes = new Map<number, number>();
  const opened: number[] = [];
  for (const match of text.matchAll(MARKDOWN_ESCAPE_LINE_END_OR_PAIRED_MARK)) {
    const [mark] = match;
    if (mark === "\n" && isBlankLineAfter(text, match.index)) opened.length = 0;
    else if (mark === opening) opened.push(match.index);
    else if (mark === closing) {
      for (const start of opened.splice(-1)) closes.set(start, match.index);
    }
  }
  return closes;
}

function normalizedLabelOf(label: string): string {
  return label.replace(WHITESPACE_RUN, " ").trim().toLowerCase();
}

function definedLabelsOf(text: string): Set<string> {
  const labels = [...text.matchAll(MARKDOWN_LINK_REFERENCE_DEFINITION)].map((definition) =>
    normalizedLabelOf(definition.groups?.["label"] ?? ""),
  );
  return new Set(labels);
}

function endOfImageAt(
  text: string,
  start: number,
  { brackets, parentheses, labels }: Pairs,
): number | undefined {
  const altEnd = brackets.get(start + 1);
  if (altEnd === undefined) return undefined;
  const afterAlt = altEnd + 1;
  const inlineEnd = parentheses.get(afterAlt);
  if (inlineEnd !== undefined) return inlineEnd + 1;
  const referenceEnd = brackets.get(afterAlt);
  if (referenceEnd !== undefined) return referenceEnd + 1;
  const labelStart = start + MARKDOWN_IMAGE_START.length;
  MARKDOWN_LINK_LABEL_UP_TO_A_BRACKET.lastIndex = labelStart;
  const label = MARKDOWN_LINK_LABEL_UP_TO_A_BRACKET.exec(text)?.[0] ?? "";
  if (text.charAt(labelStart + label.length) !== "]") return undefined;
  return labels.has(normalizedLabelOf(label)) ? afterAlt : undefined;
}

export function withoutImagesWithTheirAddresses(text: string): string {
  const pairs = {
    brackets: closesOfEachOpening(text, "[", "]"),
    parentheses: closesOfEachOpening(text, "(", ")"),
    labels: definedLabelsOf(text),
  };
  let kept = "";
  let from = 0;
  let start = text.indexOf(MARKDOWN_IMAGE_START);
  while (start !== -1) {
    const end = endOfImageAt(text, start, pairs);
    if (end !== undefined) {
      kept += text.slice(from, start);
      from = end;
    }
    start = text.indexOf(MARKDOWN_IMAGE_START, end ?? start + 1);
  }
  return kept + text.slice(from);
}
