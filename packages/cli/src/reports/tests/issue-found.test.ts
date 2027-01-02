import { worthDoing } from "@boros/application/testing";
import { MAX_SUMMARY_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  ANSWERS_ABOUT_ISSUES as ANSWERS,
  COMMIT_THAT_WAS_READ as COMMIT,
  issueFound,
  LAST_LINE_ABOUT_ISSUES as LAST_LINE,
} from "../../testing/issue-found.ts";
import { listLinesOfIssueFound } from "../issues-found.ts";

const showWhole = (told: object) => listLinesOfIssueFound(issueFound(told));
const READ = `  read: at 2026-12-28T09:00:00.000Z, in the commit ${COMMIT} of the trunk`;
const STANDS = "  state: this answer stands";

describe("the whole answer of one issue", () => {
  it("holds its page, a better way, the commit that was read, when, and that nothing was done", () => {
    const page = "https://github.com/acme/shop/issues/4";
    const suggestion = { better: "Sell maps.", why: "They sell." };
    expect(showWhole({ page, suggestion, answer: ANSWERS.same_as })).toEqual([
      "#4  Sell books",
      `  page: ${page}`,
      "  answer: the same as another",
      "  the same as #7",
      "  a better way: Sell maps.",
      "    why: They sell.",
      READ,
      STANDS,
      LAST_LINE,
    ]);
  });

  it.each([
    ["stands", "this answer stands"],
    ["waits", "this answer does not stand, and the issue waits to be read again"],
    [
      "not_compared",
      "whether this answer still stands is not known, as nothing compared it with the issue of today",
    ],
  ])("says in words that it %s", (state, words) => {
    expect(showWhole({ state }).at(-2)).toBe(`  state: ${words}`);
  });

  const PROOF = ["  point: Books are sold.", '    proof, in src/books.test.ts: it("sells")'];
  const WORTH = [
    "  worth: Books are sold at a wrong price.",
    "  trouble: the reader names what it harmed: books (event 2): Two parks of the last month.",
  ];
  const { left: _ofPartly, ...partlyDoneBefore } = ANSWERS.partly_done;
  const { left: _ofLarge, ...tooLargeBefore } = ANSWERS.too_large;
  const PARTS = [
    "  part: Books",
    "    true when it is done: Books are sold.",
    "  part: Maps",
    "    true when it is done: Maps are sold.",
  ];

  it.each<[string, object, string, string[]]>([
    ["done", ANSWERS.done, "done", [`  commit: ${COMMIT}`, ...PROOF]],
    [
      "partly done",
      ANSWERS.partly_done,
      "partly done",
      [
        `  commit: ${COMMIT}`,
        ...PROOF,
        "  missing: Maps are sold.",
        "  missing: Pens too.",
        "  work that is left: a flaw of security, small",
        "    proof of the flaw, in src/shop.ts: const open = true",
        "  trouble: the reader names what it harmed: books (event 2): Two parks of the last month.",
        "  files: src/books.ts",
      ],
    ],
    [
      "partly done, by an answer that says nothing of the work that is left",
      partlyDoneBefore,
      "partly done",
      [`  commit: ${COMMIT}`, ...PROOF, "  missing: Maps are sold.", "  missing: Pens too."],
    ],
    ["too large, by an answer that says nothing of the work", tooLargeBefore, "too large", PARTS],
    [
      "worth doing, by an answer that says how many times it was seen",
      worthDoing({
        trouble: { kind: "seen", times: 2, where: "Two parks." },
        work: "security_flaw",
        flaw: ANSWERS.done.points[0]?.proof,
      }),
      "worth doing",
      [
        "  work: a flaw of security, small",
        '    proof of the flaw, in src/books.test.ts: it("sells")',
        "  worth: Books are sold at a wrong price.",
        "  trouble: seen 2 times: Two parks.",
        "  harm of carrying it out as it is written: none was found",
        "  comes after: no other issue",
        "  files: src/books.ts",
        "  request:",
        "    Sell each book at its price.",
      ],
    ],
    [
      "out of date, as a file shows",
      ANSWERS.out_of_date,
      "out of date",
      ["  what changed: The shop moved.", "    proof, in src/shop.ts: export const street"],
    ],
    [
      "out of date, as a commit shows",
      { ...ANSWERS.out_of_date, proof: { kind: "commit", commit: COMMIT } },
      "out of date",
      ["  what changed: The shop moved.", `    proof: the commit ${COMMIT}`],
    ],
    [
      "too large",
      ANSWERS.too_large,
      "too large",
      [
        ...PARTS,
        "  work that is left: a defect, large",
        "  trouble: the reader names what it harmed: books (event 2): Two parks of the last month.",
        "  files: src/maps.ts (new)",
      ],
    ],
    [
      "waiting for a decision",
      ANSWERS.needs_decision,
      "needs a decision",
      [
        "  to decide: Which shop?",
        "  choice: The first.",
        "  choice: The second.",
        "  the reader would choose: The first, as it is open.",
      ],
    ],
    ["not known", ANSWERS.not_known, "not known", ["  why: the reader said nothing of it"]],
    [
      "worth doing",
      worthDoing({
        harm: "The check would stop its own mend.",
        comesAfter: [2, 3],
        files: [
          { path: "src/books.ts", isNew: false },
          { path: "src/maps.ts", isNew: true },
        ],
        request: "Sell books.\n\n  - at a price\n\nRefs #4",
      }),
      "worth doing",
      [
        "  work: a defect, small",
        ...WORTH,
        "  harm of carrying it out as it is written: The check would stop its own mend.",
        "  comes after: #2, #3",
        "  files: src/books.ts, src/maps.ts (new)",
        "  request:",
        "    Sell books.",
        "    - at a price",
        "    Refs #4",
      ],
    ],
    [
      "worth doing with nothing before it",
      worthDoing({ trouble: { kind: "no_case", costOfOneCase: "An hour." }, files: [] }),
      "worth doing",
      [
        "  work: a defect, small",
        "  worth: Books are sold at a wrong price.",
        "  trouble: no case was seen; what one would cost: An hour.",
        "  harm of carrying it out as it is written: none was found",
        "  comes after: no other issue",
        "  files: none was named",
        "  request:",
        "    Sell each book at its price.",
      ],
    ],
    [
      "worth doing with a request that was too long",
      worthDoing({ request: undefined, requestTooLong: { chars: 8_001, limit: 8_000 } }),
      "worth doing",
      [
        "  work: a defect, small",
        ...WORTH,
        "  harm of carrying it out as it is written: none was found",
        "  comes after: no other issue",
        "  files: src/books.ts",
        "  request: there is none, as the one that was written has 8001 characters and the limit is 8000; whoever takes the issue uses the issue's own text",
      ],
    ],
  ])("is shown of one that is %s", (_what, answer, heading, lines) => {
    expect(showWhole({ answer })).toEqual([
      "#4  Sell books",
      `  answer: ${heading}`,
      ...lines,
      READ,
      STANDS,
      LAST_LINE,
    ]);
  });

  it("names every stream that the trouble harmed, each with its event", () => {
    const streams = [
      { stream: "books", event: 2 },
      { stream: "maps", event: 7 },
    ];
    const answer = worthDoing({ trouble: { kind: "seen", streams, where: "Two parks." } });
    expect(showWhole({ answer })).toContain(
      "  trouble: the reader names what it harmed: books (event 2), maps (event 7): Two parks.",
    );
  });

  it("is not cut, and lets no text command the terminal or add a line", () => {
    const long = "w".repeat(MAX_SUMMARY_CHARS + 1);
    const printed = `\u001b[2JSell\n  books ${long}`;
    const answer = { kind: "not_known", why: printed };
    const shown = showWhole({ title: printed, answer });
    expect(shown[0]).toBe(`#4  Sell books ${long}`);
    expect(shown[2]).toBe(`  why: Sell books ${long}`);
    expect(shown).toHaveLength(6);
  });
});
