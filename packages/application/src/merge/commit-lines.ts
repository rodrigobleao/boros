import { keepFirstTextsThatFit, oneLine } from "../shared/text.ts";

// why: an intent holds a whole issue with its comments, and the message of a commit is no place for every number it names; held by "are the first ones that a message has room for when an intent asks for more"
export const MAX_COMMIT_LINES_ASKED_CHARS = 2_000;

// why: whoever may edit an issue can write an intent, and a closing word carried into the trunk would close any issue it names; held by "are only the ones that close no issue when an intent mixes them with closing ones"
const REFERENCE_THAT_CLOSES_NO_ISSUE = /\bRefs\s+#\d+\b/g;

export function commitLinesAskedIn(intent = ""): string[] {
  const references = [...intent.matchAll(REFERENCE_THAT_CLOSES_NO_ISSUE)].map(([reference]) =>
    oneLine(reference),
  );
  return [...keepFirstTextsThatFit([...new Set(references)], "\n", MAX_COMMIT_LINES_ASKED_CHARS)];
}
