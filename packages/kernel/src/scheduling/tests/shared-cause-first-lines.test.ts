import { describe, expect, it } from "vitest";
import { EVERY_FAILURE, gatesCouldNotRun, logOfProject } from "../../testing/logs-of-project.ts";
import {
  FIRST_LINES_COMPARED,
  findCauseSharedByLastFailures,
  SHORTEST_DIGEST_EVENED_OUT_CHARS,
} from "../shared-cause.ts";

const ABORTED = "ended by a signal, with exit code 134\nIt printed nothing.";
const KILLED = "ended by a signal, with exit code 137\nIt printed nothing.";

type Printed = readonly [stream: string, detail: string];

const isOneCause = ([stream, detail]: Printed, [other, detailOfOther]: Printed) => {
  const failures = [
    gatesCouldNotRun(stream, "rules", detail),
    gatesCouldNotRun(other, "rules", detailOfOther),
  ];
  return findCauseSharedByLastFailures(logOfProject(failures), EVERY_FAILURE) !== undefined;
};

const printed = (line: string) => `exit code 134\n${line}`;
const EFFECT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const OTHER_EFFECT = "C56A4180-65AA-42EC-A945-5FD21DEC0538";
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015";
const OTHER_DIGEST = "60303ae22b998861bce3b28f33eec1be";

const ALIKE: readonly { by: string; one: Printed; other: Printed }[] = [
  {
    by: "the streams that a path names, twice on a line",
    one: ["books", printed("cp /ws/books/a /ws/books/b")],
    other: ["maps", printed("cp /ws/maps/a /ws/maps/b")],
  },
  {
    by: "a stream whose name begins with that of the other",
    one: ["fix", printed("cd /ws/fix")],
    other: ["fix-again", printed("cd /ws/fix-again")],
  },
  {
    by: "a stream whose name is the beginning of that of the other",
    one: ["fix-again", printed("cd /ws/fix-again")],
    other: ["fix", printed("cd /ws/fix")],
  },
  {
    by: "streams that the first line names, with a number at an end of the name",
    one: ["issue-12", "could not start: spawn /ws/issue-12/check ENOENT"],
    other: ["7-notes", "could not start: spawn /ws/7-notes/check ENOENT"],
  },
  {
    by: "streams that the name of a branch or of a file holds",
    one: ["books", printed("boros_books-setup")],
    other: ["maps", printed("boros_maps-setup")],
  },
  {
    by: "a stream that is named by an id of boros",
    one: [EFFECT, printed(`cd /ws/${EFFECT}`)],
    other: ["maps", printed("cd /ws/maps")],
  },
  {
    by: "a stream that is named by a number, where the other is named by a word",
    one: ["7", printed("cd /ws/7")],
    other: ["maps", printed("cd /ws/maps")],
  },
  {
    by: "ids of boros, on the first line and after it",
    one: ["books", `could not start: ${EFFECT}-setup, ${EFFECT}\nin ${EFFECT}`],
    other: ["maps", `could not start: ${OTHER_EFFECT}-setup, ${OTHER_EFFECT}\nin ${OTHER_EFFECT}`],
  },
  {
    by: "digests, on the first line and after it",
    one: ["books", `could not start: boros-${DIGEST}\nin ${DIGEST}`],
    other: ["maps", `could not start: boros-${OTHER_DIGEST}\nin ${OTHER_DIGEST}`],
  },
  {
    by: "digests as short as they may be, on the first line",
    one: ["books", `could not start: ${DIGEST.slice(0, SHORTEST_DIGEST_EVENED_OUT_CHARS)}`],
    other: ["maps", `could not start: ${OTHER_DIGEST.slice(0, SHORTEST_DIGEST_EVENED_OUT_CHARS)}`],
  },
  {
    by: "numbers, whole or not, alone or in a word",
    one: ["books", printed("[71] worker3 took 1.52s of 9 for 1,204 files at 12:05")],
    other: ["maps", printed("[4052] worker12 took 2s of 10 for 87 files at 9:41")],
  },
  {
    by: "hexadecimal addresses that say they are, also with letters alone",
    one: ["books", printed("abort at 0x7ff8a1b2, 0x1")],
    other: ["maps", printed("abort at 0xDEADBEEF, 0xa")],
  },
  {
    by: "hexadecimal addresses that do not say they are, whatever they begin and end with",
    one: ["books", printed("abort at 7ffeefbff5c8, c01dbeef, 1008f3c4")],
    other: ["maps", printed("abort at f0e1, 10bc, 100834040")],
  },
];

const APART: readonly { by: string; one: Printed; other: Printed }[] = [
  {
    by: "the exit code",
    one: ["books", ABORTED],
    other: ["maps", KILLED],
  },
  {
    by: "a word",
    one: ["books", printed("Operation not permitted")],
    other: ["maps", printed("Operation not supported")],
  },
  {
    by: "a word of hexadecimal letters alone",
    one: ["books", printed("dead")],
    other: ["maps", printed("bad")],
  },
  {
    by: "a line more",
    one: ["books", "exit code 134"],
    other: ["maps", "exit code 134\nIt printed nothing."],
  },
  {
    by: "where a line ends",
    one: ["books", printed("no space\nleft")],
    other: ["maps", printed("no\n spaceleft")],
  },
  {
    by: "a number that only one has",
    one: ["books", printed("pid 71")],
    other: ["maps", printed("pid ")],
  },
  {
    by: "the name of a third stream",
    one: ["books", printed("cd /ws/games")],
    other: ["maps", printed("cd /ws/notes")],
  },
  {
    by: "a word that only begins with the name of its stream",
    one: ["b", printed("bag")],
    other: ["m", printed("mag")],
  },
  {
    by: "a word that only ends with the name of its stream",
    one: ["b", printed("tab")],
    other: ["m", printed("tam")],
  },
  {
    by: "hexadecimal digits too few for a digest, on the first line",
    one: ["books", `could not start: ${DIGEST.slice(0, SHORTEST_DIGEST_EVENED_OUT_CHARS - 1)}`],
    other: ["maps", `could not start: ${OTHER_DIGEST.slice(0, SHORTEST_DIGEST_EVENED_OUT_CHARS - 1)}`],
  },
];

describe("two failures of one command", () => {
  it.each(ALIKE)("are of one cause when what they print differs only by $by", ({ one, other }) => {
    expect(isOneCause(one, other)).toBe(true);
    expect(isOneCause(other, one)).toBe(true);
  });

  it.each(APART)("are of two causes when what they print differs by $by", ({ one, other }) => {
    expect(isOneCause(one, other)).toBe(false);
    expect(isOneCause(other, one)).toBe(false);
  });

  it("are of two causes when their exit codes differ, also when the streams are named by them", () => {
    expect(isOneCause(["134", ABORTED], ["137", KILLED])).toBe(false);
    expect(isOneCause(["134", printed("cd /ws/134")], ["137", printed("cd /ws/137")])).toBe(true);
  });

  it("are of one cause when a stream is named by a word that both print", () => {
    expect(isOneCause(["rules", printed("the rules of rules")], ["maps", printed("the rules of maps")])).toBe(
      true,
    );
  });

  it("are compared by their first lines and not by the ones after", () => {
    const linesUpTo = (count: number, last: string) =>
      [...Array.from({ length: count - 1 }, () => "a line of both"), last].join("\n");
    const differingAt = (line: number) =>
      isOneCause(["books", linesUpTo(line, "refused")], ["maps", linesUpTo(line, "lost")]);
    expect(differingAt(1)).toBe(false);
    expect(differingAt(FIRST_LINES_COMPARED)).toBe(false);
    expect(differingAt(FIRST_LINES_COMPARED + 1)).toBe(true);
  });
});
