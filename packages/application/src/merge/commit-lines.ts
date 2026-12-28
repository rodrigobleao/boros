import { oneLine } from "../shared/text.ts";

// why: whoever may edit an issue can write an intent, and a closing word carried into the trunk would close any issue it names; held by "are only the ones that close no issue when an intent mixes them with closing ones"
const REFERENCE_THAT_CLOSES_NO_ISSUE = /\bRefs\s+#\d+\b/g;

export function commitLinesAskedIn(intent = ""): string[] {
  const references = [...intent.matchAll(REFERENCE_THAT_CLOSES_NO_ISSUE)].map(([reference]) =>
    oneLine(reference),
  );
  return [...new Set(references)];
}
