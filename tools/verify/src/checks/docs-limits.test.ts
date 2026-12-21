import { describe, expect, it } from "vitest";
import { MAX_AGENT_GUIDE_LINES, MAX_DECISION_RECORDS, MAX_GLOSSARY_TERMS } from "../constants.ts";
import { agentGuideFindings, decisionRecordFindings, glossaryFindings } from "./docs-limits.ts";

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
