import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const WHEN = "2023-11-14T22:14:20.000Z";
const ESCAPE = "\u001b";
const BELL = "\u0007";

const PATHS = ["docs/architecture.md", "docs/glossary.md", "prices.txt"];

function retryAfterClash(clashing?: { count: number; paths: string[] }) {
  const feedback = clashing === undefined ? { kind: "conflict" } : { kind: "conflict", clashing };
  return { type: "StepRetryGranted", step: 0, attempt: 2, feedback };
}

describe("the retry granted for a clash with the trunk, in the history of a stream", () => {
  it.each([
    [
      "says how many files clashed and names the first",
      retryAfterClash({ count: 3, paths: PATHS }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 3 files, the first docs/architecture.md",
    ],
    [
      "names the one file that clashed",
      retryAfterClash({ count: 1, paths: ["prices.txt"] }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 1 file, prices.txt",
    ],
    [
      "says how many files clashed in all when the list of their paths was cut",
      retryAfterClash({ count: 45, paths: PATHS }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 45 files, the first docs/architecture.md",
    ],
    [
      "says that there were several files when only one of them has its path kept",
      retryAfterClash({ count: 2, paths: ["prices.txt"] }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 2 files, the first prices.txt",
    ],
    [
      "says how many files clashed and names none when no path was kept",
      retryAfterClash({ count: 2, paths: [] }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 2 files",
    ],
    [
      "says that one file clashed and does not name it when its path was not kept",
      retryAfterClash({ count: 1, paths: [] }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 1 file",
    ],
    [
      "says no number and no path for a clash recorded without them",
      retryAfterClash(),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines",
    ],
    [
      "says after the files that the retry is handed to the rescue",
      { ...retryAfterClash({ count: 3, paths: PATHS }), rescue: true },
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 3 files, the first docs/architecture.md, handed to the rescue",
    ],
    [
      "stays on one line when the path holds a line break",
      retryAfterClash({ count: 1, paths: ["docs/price\nlist.md"] }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 1 file, docs/price list.md",
    ],
    [
      "shows a path without what would command the terminal",
      retryAfterClash({ count: 1, paths: [`docs/${ESCAPE}[31mprices${ESCAPE}[39m${BELL}.md`] }),
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 1 file, docs/prices.md",
    ],
    [
      "keeps what follows the path when the path opens a terminal sequence that it does not close",
      { ...retryAfterClash({ count: 1, paths: [`prices.txt${ESCAPE}]0;title`] }), rescue: true },
      "retry granted, step 1, attempt 2, after a trunk that took the same lines in 1 file, prices.txt, handed to the rescue",
    ],
  ])("%s", (_what, body, line) => {
    expect(historyLines(listed([body]))).toEqual([`${WHEN}  ${line}`]);
  });
});
