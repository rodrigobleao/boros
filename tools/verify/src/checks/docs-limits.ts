import {
  AGENT_GUIDE_PATH,
  DECISION_RECORD_NAME,
  DECISION_RECORDS_DIR,
  GLOSSARY_PATH,
  GLOSSARY_TERM_PREFIX,
  MAX_AGENT_GUIDE_LINES,
  MAX_DECISION_RECORDS,
  MAX_GLOSSARY_TERMS,
} from "../constants.ts";
import type { Finding } from "../finding.ts";

function lineCount(text: string): number {
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

export function glossaryFindings(glossary: string): Finding[] {
  const terms = glossary.split("\n").filter((line) => line.startsWith(GLOSSARY_TERM_PREFIX));
  if (terms.length <= MAX_GLOSSARY_TERMS) return [];
  return [
    {
      rule: "boros/glossary-size",
      where: GLOSSARY_PATH,
      problem: `The glossary has ${terms.length} terms. The limit is ${MAX_GLOSSARY_TERMS}.`,
      fix: "Remove a term that a common word already covers, or merge two terms that name the same thing.",
    },
  ];
}

export function decisionRecordFindings(fileNames: readonly string[]): Finding[] {
  const findings: Finding[] = fileNames
    .filter((name) => !DECISION_RECORD_NAME.test(name))
    .map((name) => ({
      rule: "boros/decision-record-name",
      where: `${DECISION_RECORDS_DIR}/${name}`,
      problem: "The file name does not follow the pattern of a decision record.",
      fix: "Rename it to four digits, a dash and lower-case words joined by dashes, for example 0009-merge-by-risk.md.",
    }));
  if (fileNames.length > MAX_DECISION_RECORDS) {
    findings.push({
      rule: "boros/decision-record-count",
      where: DECISION_RECORDS_DIR,
      problem: `There are ${fileNames.length} decision records. The limit is ${MAX_DECISION_RECORDS}.`,
      fix: "A record explains a choice that is hard to reverse. Move behavior into code, a lint rule or policy, and delete the record that only described it.",
    });
  }
  return findings;
}

export function agentGuideFindings(guide: string): Finding[] {
  const lines = lineCount(guide);
  if (lines <= MAX_AGENT_GUIDE_LINES) return [];
  return [
    {
      rule: "boros/agent-guide-size",
      where: AGENT_GUIDE_PATH,
      problem: `The agent guide has ${lines} lines. The limit is ${MAX_AGENT_GUIDE_LINES}.`,
      fix: "Keep the guide a map. Move detail into docs/ and link to it, or turn the instruction into a lint rule.",
    },
  ];
}
