import { orderOpenIssues, tellWhatIssuesCameTo } from "@boros/application";
import { directoryOf, issuesUnderReading, worthDoing } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  type Call,
  type CommandLineBench,
  ENDED_BADLY,
  ENDED_WELL,
  said,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";
import { LAST_LINE_ABOUT_ISSUES as LAST_LINE } from "../../testing/issue-found.ts";
import type { PartsOfCommandLine } from "../command-table.ts";

const benchOfTest = useCommandLineBench();

const COMMANDS_TERMINAL = "\u001b[2JBooks are sold at a wrong price.";

const linesOfOutput = ({ calls }: CommandLineBench) =>
  calls.filter(([part]: Call) => part === "output").map(([, line]) => String(line).trimEnd());

async function shopWhoseIssuesWereRead() {
  const under = issuesUnderReading({ issues: 2 });
  under.answerWith({ 1: worthDoing({ worth: COMMANDS_TERMINAL }) });
  await under.read();
  const app = { ...under.app, projects: directoryOf(under.project) };
  const bench = benchOfTest();
  const words = ["--project", bench.write("read.json", under.project), "--data", bench.dataDir];
  const parts: Partial<PartsOfCommandLine> = { compose: () => app, tellWhatIssuesCameTo, orderOpenIssues };
  const found = () => tellWhatIssuesCameTo(under.app, under.project);
  const carryOut = (...asked: string[]) => bench.carryOut(["issues", ...asked, ...words], parts);
  return { ...under, bench, carryOut, found };
}

describe("boros issues", () => {
  it("lists what was found of each open issue of the project", async () => {
    const { app, project, bench, carryOut } = await shopWhoseIssuesWereRead();
    expect(await carryOut()).toEqual(ENDED_WELL);
    const [first, ...others] = linesOfOutput(bench);
    expect(first).toMatch(/^2 open issues, 1 with an answer that stands, 1 waiting to be read; the readings/);
    expect(others).toEqual([
      "worth doing: 1",
      "  #1  Issue 1",
      "    a defect, small work: Books are sold at a wrong price.",
      "not known: 1",
      "  #2  Issue 2  (waits to be read again)",
      "    why: the reader said nothing of it",
      LAST_LINE,
    ]);
    const [, , of] = bench.calls.find(([part]) => part === "tellWhatIssuesCameTo") ?? [];
    expect(of).toEqual(project);
    expect(app.world.requests).toHaveLength(1);
  });

  it("gives the same facts as one line of JSON with --json, whole and with what the terminal is spared", async () => {
    const { bench, carryOut, found } = await shopWhoseIssuesWereRead();
    expect(await carryOut("--json")).toEqual(ENDED_WELL);
    const lines = linesOfOutput(bench);
    expect(lines).toEqual([JSON.stringify(await found())]);
    expect(JSON.parse(lines[0] ?? "").issues[0].answer.worth).toBe(COMMANDS_TERMINAL);
  });

  it.each(["1", "#1"])("shows the whole answer of the one issue that is named: %s", async (named) => {
    const { bench, carryOut } = await shopWhoseIssuesWereRead();
    expect(await carryOut(named)).toEqual(ENDED_WELL);
    const lines = linesOfOutput(bench);
    expect(lines[0]).toBe("#1  Issue 1");
    expect(lines).toContain("  files: src/books.ts");
    expect(lines.at(-1)).toBe(LAST_LINE);
  });

  it("gives the whole answer of one as one line of JSON with --json", async () => {
    const { bench, carryOut, found } = await shopWhoseIssuesWereRead();
    expect(await carryOut("2", "--json")).toEqual(ENDED_WELL);
    const { issues } = await found();
    const [ofTwo] = issues.filter(({ number }) => number === 2);
    expect(linesOfOutput(bench)).toEqual([JSON.stringify(ofTwo)]);
  });

  it("fails, and says so on the error output, when it has no answer for the one that is named", async () => {
    const { bench, carryOut } = await shopWhoseIssuesWereRead();
    expect(await carryOut("3")).toEqual({
      ...ENDED_BADLY,
      errorOutput:
        "boros: no answer to show for the issue #3 of the project shop: boros issues lists the ones that have one\n",
    });
    expect(linesOfOutput(bench)).toEqual([]);
  });

  it("says what the readings consumed and that the issues are not read, for a project that does not ask for it", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["issues", ...bench.ofShop], { tellWhatIssuesCameTo });
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls.filter(([part]) => part === "output")).toEqual(
      said(
        "the issues of this project are not read; the readings of the last 7 days consumed 0 tokens, $0.00, in 0 runs",
        "the file of the project does not ask for it: the key read, in its issues, does",
        "no issue has an answer yet",
        LAST_LINE,
      ),
    );
  });
});

describe("boros issues --order", () => {
  const improvement = (told: object = {}) =>
    worthDoing({
      work: "improvement",
      trouble: { kind: "no_case", costOfOneCase: "An hour." },
      files: [],
      ...told,
    });

  async function shopWithAnOrder() {
    const under = issuesUnderReading();
    const openedAt = InstantSchema.parse(under.clock.now());
    for (const label of ["boros", "Boros", "boros"]) {
      under.openIssues.open(under.project, { labels: [label], openedAt });
    }
    under.answerWith({ 1: improvement(), 2: improvement({ size: "large" }), 3: improvement() });
    await under.read();
    under.openIssues.block(under.project, 1, 2);
    const app = { ...under.app, projects: directoryOf(under.project) };
    const bench = benchOfTest();
    const words = ["--project", bench.write("order.json", under.project), "--data", bench.dataDir];
    const parts: Partial<PartsOfCommandLine> = { compose: () => app, orderOpenIssues };
    const carryOut = (...asked: string[]) => bench.carryOut(["issues", "--order", ...asked, ...words], parts);
    return { ...under, bench, carryOut };
  }

  it("shows which issue is next and why, then the others by their reasons, and starts nothing", async () => {
    const { app, bench, carryOut } = await shopWithAnOrder();
    expect(await carryOut()).toEqual(ENDED_WELL);
    expect(linesOfOutput(bench).slice(0, 9)).toEqual([
      "2 issues may be taken, the first first; 1 may not",
      "1. #2  Issue 2  3 points",
      "    3 improvement, +2 lets 1 go on, large, divided by 2, raised to the points of #1, which waits for it",
      "2. #3  Issue 3  3 points",
      "    3 improvement, small",
      "blocked by another issue: 1",
      "  #1  Issue 1",
      "    by #2",
      "Nothing was started from this order: the owner looks at it first.",
    ]);
    expect(app.world.requests).toHaveLength(1);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual([]);
  });

  it("gives the same with every field as one line of JSON with --json", async () => {
    const { app, project, bench, carryOut } = await shopWithAnOrder();
    expect(await carryOut("--json")).toEqual(ENDED_WELL);
    expect(linesOfOutput(bench)).toEqual([JSON.stringify(await orderOpenIssues(app, project))]);
  });

  it("refuses a number, and reads nothing", async () => {
    const { bench, carryOut } = await shopWithAnOrder();
    expect(await carryOut("2")).toEqual({
      code: 2,
      errorOutput: "",
      errorOutputOfProcess:
        "boros: --order: it puts all the issues in order and takes no number, as in boros issues --order\n",
    });
    expect(bench.calls.filter(([part]) => part === "orderOpenIssues")).toEqual([]);
  });
});
