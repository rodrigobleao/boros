import { GateNameSchema, InstantSchema, MAX_GATE_DETAIL_CHARS, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { cutDetailToReportLength } from "./carry-out-gates.ts";
import { evidenceOf } from "./evidence.ts";
import { readFactKey } from "./evidence-fact.ts";
import { TEST_PROJECT } from "./testing/fakes.ts";
import { historyOfBodies, opened, refused } from "./testing/stored.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;
const ROOM_CHARS = 160;

const HEADING = "The check verify at the remote ended as failure. https://forge.test/runs/7";
const BEFORE_OUTPUT = `${HEADING}\nThe end of what it printed:\n`;
const EXIT_LINE = "##[error]Process completed with exit code 1.";
const ANNOTATION = "GitHub says of it: The job has exceeded the maximum execution time of 10m0s";
const REFUSED_TOO = "These checks refused the work too: mutation, static.";
const ENDED_BADLY = "These checks did not end well either: audit (cancelled), build (stale).";

const factOf = (...details: string[]) => {
  const refusals = details.map((detail, index) => [SINCE + index, refused("verify", detail)] as const);
  const history = historyOfBodies("books", [[SINCE, opened], ...refusals]);
  const { facts } = evidenceOf(TEST_PROJECT.id, [history], NOW);
  return facts.find((fact) => fact.startsWith("gate: ")) ?? "";
};

const saidLastTimeOf = (detail: string) => {
  const start = "gate: verify » refused work 1 time in 1 stream. The last time: ";
  const fact = factOf(detail);
  expect(fact.startsWith(start)).toBe(true);
  return fact.slice(start.length);
};

const cutToReport = (detail: string) => {
  const gate = GateNameSchema.parse("verify");
  const outcome = cutDetailToReportLength({ kind: "failed", gate, detail });
  if (outcome.kind !== "failed") throw new Error("The refusal is no refusal any more.");
  expect(outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
  return outcome.detail;
};

describe("the fact of a check at the remote that printed something", () => {
  it("says what it printed, on one line, and neither its name again, nor its address, nor what boros writes before the output", () => {
    expect(factOf(`${BEFORE_OUTPUT}FAIL a.test.ts\n  expected 2,\tgot 3\n`)).toBe(
      "gate: verify » refused work 1 time in 1 stream. The last time: FAIL a.test.ts expected 2, got 3",
    );
  });

  it("says it of a check with no address too, whatever its name and however it ended", () => {
    const heading = "The check test (node 24, shard 1 of 3) at the remote ended as timed_out.";
    expect(saidLastTimeOf(`${heading}\nThe end of what it printed:\ntoo slow\n`)).toBe("too slow");
  });

  it("holds output that just fills the room whole, and loses the first characters of longer output, with no mark", () => {
    const justFits = `a${"x".repeat(ROOM_CHARS - 2)}z`;
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${justFits}\n`)).toBe(justFits);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}b${justFits}\n`)).toBe(justFits);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${"FAIL b.test.ts\n".repeat(50)}${justFits}\n`)).toBe(justFits);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${justFits.slice(1)}\n`)).toBe(justFits.slice(1));
  });

  it("says the end of output whose middle was cut out of the report, without the mark of the cut", () => {
    const output = `${"x".repeat(MAX_GATE_DETAIL_CHARS)}\n2 wrong changes went unnoticed\n`;
    const detail = cutToReport(`${BEFORE_OUTPUT}${output}`);
    expect(detail.startsWith(`${HEADING}\n[what came between is not shown]\nx`)).toBe(true);
    expect(saidLastTimeOf(detail)).toBe(`${"x".repeat(ROOM_CHARS - 31)} 2 wrong changes went unnoticed`);
  });

  it("says all that is left of output of which little was left after the cut", () => {
    const detail = `${HEADING}\n[what came between is not shown]\n2 tests failed`;
    expect(saidLastTimeOf(detail)).toBe("2 tests failed");
  });

  it("says the end of output when the cut took the first line, which was too long to keep", () => {
    const longHeading = `The check ${"n".repeat(300)} at the remote ended as failure.`;
    const output = `${"x".repeat(MAX_GATE_DETAIL_CHARS)}\n2 tests failed\n`;
    const detail = cutToReport(`${longHeading}\nThe end of what it printed:\n${output}`);
    expect(detail.startsWith("[the start of the output is not shown]\nx")).toBe(true);
    expect(saidLastTimeOf(detail)).toBe(`${"x".repeat(ROOM_CHARS - 15)} 2 tests failed`);
  });

  it("says short output alone when the cut left the end of a long first line before it", () => {
    const longHeading = `The check ${"n".repeat(300)} at the remote ended as failure.`;
    const manyOthers = `These checks refused the work too: ${"m".repeat(1_700)}.`;
    const detail = cutToReport(
      `${longHeading}\nThe end of what it printed:\nFAIL a.test.ts\n2 tests failed\n\n${manyOthers}`,
    );
    expect(detail).toMatch(
      /^\[the start of the output is not shown\]\nn+ at the remote ended as failure\.\nThe end of what it printed:\nFAIL/,
    );
    expect(saidLastTimeOf(detail)).toBe("FAIL a.test.ts 2 tests failed");
  });
});

describe("what boros and the forge write after the output of a check at the remote", () => {
  it.each([
    ["what GitHub says of it", [ANNOTATION]],
    ["the checks that refused the work too", [REFUSED_TOO]],
    ["the checks that did not end well either", [ENDED_BADLY]],
    ["what GitHub says of it and the checks that did not end well either", [ANNOTATION, ENDED_BADLY]],
    ["all of these lines", [ANNOTATION, REFUSED_TOO, ENDED_BADLY]],
  ])("takes no room of the fact when it is %s", (_what, added) => {
    const after = added.map((line) => `\n${line}`).join("");
    const output = "FAIL a.test.ts\n2 tests failed";
    const said = "FAIL a.test.ts 2 tests failed";
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${output}\n${after}`)).toBe(said);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${output}${after}`)).toBe(said);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${output}\n${EXIT_LINE}\n${after}`)).toBe(said);
    const long = "x".repeat(MAX_GATE_DETAIL_CHARS);
    expect(saidLastTimeOf(cutToReport(`${BEFORE_OUTPUT}${long}\n${output}\n${after}`))).toBe(
      `${"x".repeat(ROOM_CHARS - 1 - said.length)} ${said}`,
    );
  });

  it.each([
    "##[error]Process completed with exit code 1.\n",
    "##[error]Process completed with exit code 137.",
    "##[error]Process completed with exit code -1073741819.\r\n",
  ])("takes no room of the fact when it is the line of the forge with the exit code: %j", (line) => {
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}FAIL a.test.ts\n2 tests failed\n${line}`)).toBe(
      "FAIL a.test.ts 2 tests failed",
    );
  });

  it("is told from an error of the forge that says more than an exit code", () => {
    const line = "##[error]The job has exceeded the maximum execution time of 10m0s";
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}41 tests passed\n${line}\n`)).toBe(`41 tests passed ${line}`);
  });
});

describe("a sentence of boros or of the forge that a check at the remote printed itself", () => {
  it.each([
    HEADING,
    "The end of what it printed:",
    "[the start of the output is not shown]",
    "[what came between is not shown]",
    ANNOTATION,
    REFUSED_TOO,
    ENDED_BADLY,
    EXIT_LINE,
  ])("is output, and stays, at the start and in the middle of it: %s", (sentence) => {
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${sentence}\n2 tests failed\n`)).toBe(
      `${sentence} 2 tests failed`,
    );
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}FAIL a.test.ts\n${sentence}\n2 tests failed\n`)).toBe(
      `FAIL a.test.ts ${sentence} 2 tests failed`,
    );
  });

  it.each([ANNOTATION, REFUSED_TOO, ENDED_BADLY])(
    "stays as the last line of the output, which ends its line as no line that boros adds does: %s",
    (sentence) => {
      expect(saidLastTimeOf(`${BEFORE_OUTPUT}expected\n${sentence}\n`)).toBe(`expected ${sentence}`);
    },
  );

  it.each(["GitHub says no", "These checks refused nothing", "These checks did not run"])(
    "is told from a last line that only starts like one that boros adds: %s",
    (line) => {
      expect(saidLastTimeOf(`${BEFORE_OUTPUT}2 tests failed\n${line}`)).toBe(`2 tests failed ${line}`);
    },
  );

  it("stays when the words of the exit code end a line that says something before them", () => {
    const line = `Not noticed: ${EXIT_LINE}`;
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}FAIL a.test.ts\n${line}\n`)).toBe(`FAIL a.test.ts ${line}`);
  });
});

describe("the fact of a check at the remote of which no output is there", () => {
  it.each([
    ["did not end in time", "The check verify at the remote did not end in 10 minutes."],
    ["has no log", HEADING],
    ["has no log and no address", "The check verify at the remote ended as failure."],
  ])("says how it ended, when it %s", (_why, detail) => {
    expect(saidLastTimeOf(detail)).toBe(detail);
  });

  it("says how it ended and what stands after it, when it has no log and other lines were added", () => {
    expect(saidLastTimeOf(`${HEADING}\n${REFUSED_TOO}`)).toBe(`${HEADING} ${REFUSED_TOO}`);
    expect(saidLastTimeOf(`${HEADING}\n${ANNOTATION}`)).toBe(`${HEADING} ${ANNOTATION}`);
    expect(saidLastTimeOf(`${HEADING}\n${ANNOTATION}\n${REFUSED_TOO}\n${ENDED_BADLY}`)).toBe(
      `${HEADING} ${ANNOTATION} The [cut]`,
    );
  });

  it("says how it ended when its log held only the line of the forge with the exit code, or only empty lines", () => {
    const start = `${HEADING} The end of what it printed:`;
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${EXIT_LINE}\n`)).toBe(`${start} ${EXIT_LINE}`);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}\n \n${EXIT_LINE}\n`)).toBe(`${start} ${EXIT_LINE}`);
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}${EXIT_LINE}\n\n${REFUSED_TOO}`)).toBe(
      `${start} ${EXIT_LINE} These [cut]`,
    );
    expect(saidLastTimeOf(`${BEFORE_OUTPUT}\n \n`)).toBe(start);
  });
});

describe("the fact of a gate of this machine", () => {
  it("says its short output whole, and how it ended", () => {
    expect(saidLastTimeOf("FAIL a.test.ts\n  expected 2, got 3\nexit code 1")).toBe(
      "FAIL a.test.ts expected 2, got 3 exit code 1",
    );
  });

  it("says the first words of output that no report cut, also when it holds sentences that boros writes elsewhere", () => {
    const long = `${"x".repeat(400)}\nexit code 1`;
    expect(saidLastTimeOf(`FAIL a.test.ts\n${long}`)).toBe(`FAIL a.test.ts ${"x".repeat(139)} [cut]`);
    expect(saidLastTimeOf("one\ntwo\n[what came between is not shown]\nexit code 1")).toBe(
      "one two [what came between is not shown] exit code 1",
    );
  });

  it.each([
    "The check of the types refused the work.",
    "The check verify ended as failure.",
    "The check verify at the remote did not end in 10 minutes.",
    "The gate verify at the remote ended as failure.",
    "expected The check verify at the remote ended as failure.",
  ])(
    "says its first words when the line that comes before an output follows another first line: %s",
    (first) => {
      expect(saidLastTimeOf(`${first}\nThe end of what it printed:\nno\nexit code 1`)).toBe(
        `${first} The end of what it printed: no exit code 1`,
      );
    },
  );

  it("says its first words when it starts like a check at the remote and no output is said to follow", () => {
    expect(saidLastTimeOf("The check verify at the remote ended as failure.\nno\nexit code 1")).toBe(
      "The check verify at the remote ended as failure. no exit code 1",
    );
  });

  it("says the end of output that was cut, with its first line kept or not", () => {
    const end = `${"x".repeat(MAX_GATE_DETAIL_CHARS)}\nexpected 2, got 3`;
    const said = `${"x".repeat(ROOM_CHARS - 18)} expected 2, got 3`;
    expect(saidLastTimeOf(cutToReport(`$ run-the-tests\n${end}`))).toBe(said);
    expect(saidLastTimeOf(cutToReport(end))).toBe(said);
  });
});

describe("the key of the fact of a gate", () => {
  it("is what it was before the end of the output was said, so that what boros asked for already is known by it", () => {
    const key = "gate: verify";
    const asked = `${key} » refused work 1 time in 1 stream. The last time: ${HEADING} The end of what it printed: no`;
    expect(readFactKey(asked)).toBe(key);
    expect(readFactKey(factOf(`${BEFORE_OUTPUT}no\n`))).toBe(key);
    expect(readFactKey(factOf(HEADING))).toBe(key);
    expect(readFactKey(factOf(cutToReport(`${BEFORE_OUTPUT}${"no\n".repeat(1_000)}`)))).toBe(key);
  });

  it("stands before the count of every refusal and the output of the last one alone", () => {
    expect(
      factOf(`${BEFORE_OUTPUT}3 tests failed\n`, "no\nexit code 1", `${BEFORE_OUTPUT}1 test failed\n`),
    ).toBe("gate: verify » refused work 3 times in 1 stream. The last time: 1 test failed");
  });
});
