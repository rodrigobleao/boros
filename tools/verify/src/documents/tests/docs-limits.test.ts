import { describe, expect, it } from "vitest";
import {
  DECISION_RECORDS_LONGER_THAN_THE_LIMIT,
  MAX_AGENT_GUIDE_LINES,
  MAX_DECISION_RECORD_LINES,
  MAX_DECISION_RECORDS,
  MAX_GLOSSARY_TERMS,
} from "../../constants.ts";
import {
  agentGuideFindings,
  decisionRecordFindings,
  decisionRecordLengthFindings,
  glossaryFindings,
} from "../docs-limits.ts";

const glossaryWith = (terms: number) =>
  `# Glossary\n\n${Array.from({ length: terms }, (_, index) => `## Term ${index}\n\nMeaning.\n`).join("\n")}`;

const recordNames = (count: number) =>
  Array.from({ length: count }, (_, index) => `${String(index + 1).padStart(4, "0")}-a-decision.md`);

describe("the glossary", () => {
  it("may hold up to the limit of terms", () => {
    expect(glossaryFindings(glossaryWith(MAX_GLOSSARY_TERMS))).toEqual([]);
  });

  it("is refused with one term more, and the finding says how many there are", () => {
    const [finding] = glossaryFindings(glossaryWith(MAX_GLOSSARY_TERMS + 1));
    expect(finding?.rule).toBe("boros/glossary-size");
    expect(finding?.problem).toContain(String(MAX_GLOSSARY_TERMS + 1));
  });

  it("counts only second-level headings as terms", () => {
    expect(glossaryFindings(`# Glossary\n\n### Not a term\n\n${"text\n".repeat(40)}`)).toEqual([]);
  });
});

describe("the decision records", () => {
  it("may reach the limit when every file is well named", () => {
    expect(decisionRecordFindings(recordNames(MAX_DECISION_RECORDS))).toEqual([]);
  });

  it("are refused beyond the limit", () => {
    const rules = decisionRecordFindings(recordNames(MAX_DECISION_RECORDS + 1)).map((f) => f.rule);
    expect(rules).toEqual(["boros/decision-record-count"]);
  });

  it("name each badly named file", () => {
    const findings = decisionRecordFindings(["0001-functional-core.md", "Notes.md", "12-short-number.md"]);
    expect(findings.map((finding) => finding.where)).toEqual([
      "docs/adr/Notes.md",
      "docs/adr/12-short-number.md",
    ]);
  });
});

describe("the agent guide", () => {
  it("may be as long as the limit", () => {
    expect(agentGuideFindings("line\n".repeat(MAX_AGENT_GUIDE_LINES))).toEqual([]);
  });

  it("is refused one line longer", () => {
    const [finding] = agentGuideFindings("line\n".repeat(MAX_AGENT_GUIDE_LINES + 1));
    expect(finding?.rule).toBe("boros/agent-guide-size");
  });
});

describe("the numbers of the decision records", () => {
  it("are refused when two records bear one, and the fix names the next free number", () => {
    const findings = decisionRecordFindings([
      "0001-functional-core.md",
      "0008-merge-by-risk.md",
      "0007-named-values.md",
      "0007-a-run-is-a-job.md",
    ]);

    expect(findings).toEqual([
      {
        rule: "boros/decision-record-number",
        where: "docs/adr",
        problem: "The records 0007-a-run-is-a-job.md, 0007-named-values.md bear one number, 0007.",
        fix: "Give the newer one the next free number, 0009, and correct the links to it.",
      },
    ]);
  });

  it("are refused once for each number that is shared", () => {
    const findings = decisionRecordFindings([
      "0001-a.md",
      "0001-b.md",
      "0001-c.md",
      "0002-a.md",
      "0002-b.md",
    ]);

    expect(findings.map((finding) => finding.problem)).toEqual([
      "The records 0001-a.md, 0001-b.md, 0001-c.md bear one number, 0001.",
      "The records 0002-a.md, 0002-b.md bear one number, 0002.",
    ]);
  });

  it("are read only from the records that are well named", () => {
    const rules = decisionRecordFindings(["0001-a.md", "0001-Notes.md"]).map((finding) => finding.rule);

    expect(rules).toEqual(["boros/decision-record-name"]);
  });
});

describe("the length of a decision record", () => {
  const recordWithLines = (name: string, lines: number) => ({ name, text: "line\n".repeat(lines) });

  it("may reach the limit of lines", () => {
    expect(
      decisionRecordLengthFindings([recordWithLines("0001-a.md", MAX_DECISION_RECORD_LINES)], []),
    ).toEqual([]);
  });

  it("is refused one line past the limit, with how many lines it has", () => {
    const findings = decisionRecordLengthFindings(
      [recordWithLines("0001-a.md", MAX_DECISION_RECORD_LINES + 1)],
      [],
    );

    expect(findings).toEqual([
      {
        rule: "boros/decision-record-length",
        where: "docs/adr/0001-a.md",
        problem: `The record has ${MAX_DECISION_RECORD_LINES + 1} lines. The limit is ${MAX_DECISION_RECORD_LINES}.`,
        fix: "Keep a record under a page: context, decision, consequences. Move behavior into code, a lint rule or policy, and say in the record only why the choice was made.",
      },
    ]);
  });

  it("is let past the limit for a record of the list", () => {
    const records = [recordWithLines("0017-a.md", MAX_DECISION_RECORD_LINES + 1)];

    expect(decisionRecordLengthFindings(records, ["0017-a.md"])).toEqual([]);
  });

  it.each([
    ["is back within the limit", [recordWithLines("0017-a.md", MAX_DECISION_RECORD_LINES)]],
    ["is gone", []],
  ])("refuses a record of the list that %s, so the list only shrinks", (_what, records) => {
    expect(decisionRecordLengthFindings(records, ["0017-a.md"])).toEqual([
      {
        rule: "boros/decision-record-length",
        where: "tools/verify/src/constants.ts",
        problem:
          "0017-a.md is on the list of records allowed past the limit of lines, and is no longer past it.",
        fix: "Take it off DECISION_RECORDS_LONGER_THAN_THE_LIMIT: the list only shrinks.",
      },
    ]);
  });

  it("lets through by default the records that were past the limit when it was set", () => {
    const records = DECISION_RECORDS_LONGER_THAN_THE_LIMIT.map((name) =>
      recordWithLines(name, MAX_DECISION_RECORD_LINES + 1),
    );

    expect(DECISION_RECORDS_LONGER_THAN_THE_LIMIT).toEqual([
      "0017-a-stream-can-be-stopped-taken-up-again-and-let-in.md",
    ]);
    expect(decisionRecordLengthFindings(records)).toEqual([]);
  });
});
