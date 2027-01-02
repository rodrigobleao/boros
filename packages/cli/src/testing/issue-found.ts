import { type IssueFound, IssueFoundSchema } from "@boros/application";
import { workLeft, worthDoing } from "@boros/application/testing";

export const COMMIT_THAT_WAS_READ = "0123456789abcdef0123456789abcdef01234567";
export const LAST_LINE_ABOUT_ISSUES = "Nothing was closed and nothing was sent: the owner decides.";

const points = [{ point: "Books are sold.", proof: { file: "src/books.test.ts", quote: 'it("sells")' } }];
export const ANSWERS_ABOUT_ISSUES = {
  needs_decision: {
    kind: "needs_decision",
    question: "Which shop?",
    choices: ["The first.", "The second."],
    wouldChoose: "The first, as it is open.",
  },
  done: { kind: "done", commit: COMMIT_THAT_WAS_READ, points },
  same_as: { kind: "same_as", issue: 7 },
  out_of_date: {
    kind: "out_of_date",
    changed: "The shop moved.",
    proof: { kind: "file", file: "src/shop.ts", quote: "export const street" },
  },
  partly_done: {
    kind: "partly_done",
    commit: COMMIT_THAT_WAS_READ,
    points,
    missing: ["Maps are sold.", "Pens too."],
    left: workLeft({ work: "security_flaw", flaw: { file: "src/shop.ts", quote: "const open = true" } }),
  },
  too_large: {
    kind: "too_large",
    parts: [
      { title: "Books", trueWhenDone: "Books are sold." },
      { title: "Maps", trueWhenDone: "Maps are sold." },
    ],
    left: workLeft({ files: [{ path: "src/maps.ts", isNew: true }], size: "large" }),
  },
  worth_doing: worthDoing(),
  not_known: { kind: "not_known", why: "the reader said nothing of it" },
};

export const issueFound = (told: object = {}): IssueFound =>
  IssueFoundSchema.parse({
    number: 4,
    title: "Sell books",
    changedAt: 1,
    answer: ANSWERS_ABOUT_ISSUES.done,
    commit: COMMIT_THAT_WAS_READ,
    readAt: Date.UTC(2026, 11, 28, 9),
    state: "stands",
    ...told,
  });
