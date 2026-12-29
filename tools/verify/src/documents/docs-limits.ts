import {
  AGENT_GUIDE_PATH,
  DECISION_RECORD_NAME,
  DECISION_RECORDS_DIR,
  DECISION_RECORDS_LONGER_THAN_THE_LIMIT,
  DIGITS_OF_A_DECISION_RECORD_NUMBER,
  GLOSSARY_PATH,
  GLOSSARY_TERM_PREFIX,
  MAX_AGENT_GUIDE_LINES,
  MAX_DECISION_RECORD_LINES,
  MAX_DECISION_RECORDS,
  MAX_GLOSSARY_TERMS,
} from "../constants.ts";
import type { Finding } from "../finding.ts";

const PATH_OF_THE_CONSTANTS = "tools/verify/src/constants.ts";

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

function numberOfRecord(name: string): string {
  return name.slice(0, DIGITS_OF_A_DECISION_RECORD_NUMBER);
}

function sharedNumberFindings(wellNamed: readonly string[]): Finding[] {
  const namesOfEachNumber = Map.groupBy([...wellNamed].sort(), numberOfRecord);
  const nextFreeNumber = String(Math.max(...wellNamed.map((name) => Number(numberOfRecord(name)))) + 1);
  return [...namesOfEachNumber]
    .filter(([, names]) => names.length > 1)
    .map(([number, names]) => ({
      rule: "boros/decision-record-number",
      where: DECISION_RECORDS_DIR,
      problem: `The records ${names.join(", ")} bear one number, ${number}.`,
      fix: `Give the newer one the next free number, ${nextFreeNumber.padStart(DIGITS_OF_A_DECISION_RECORD_NUMBER, "0")}, and correct the links to it.`,
    }));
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
  findings.push(...sharedNumberFindings(fileNames.filter((name) => DECISION_RECORD_NAME.test(name))));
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

export type DecisionRecord = Readonly<{ name: string; text: string }>;

export function decisionRecordLengthFindings(
  records: readonly DecisionRecord[],
  longerThanTheLimit: readonly string[] = DECISION_RECORDS_LONGER_THAN_THE_LIMIT,
): Finding[] {
  const isPastTheLimit = (record: DecisionRecord) => lineCount(record.text) > MAX_DECISION_RECORD_LINES;
  const tooLong = records
    .filter((record) => isPastTheLimit(record) && !longerThanTheLimit.includes(record.name))
    .map((record) => ({
      rule: "boros/decision-record-length",
      where: `${DECISION_RECORDS_DIR}/${record.name}`,
      problem: `The record has ${lineCount(record.text)} lines. The limit is ${MAX_DECISION_RECORD_LINES}.`,
      fix: "Keep a record under a page: context, decision, consequences. Move behavior into code, a lint rule or policy, and say in the record only why the choice was made.",
    }));
  const noLongerTooLong = longerThanTheLimit
    .filter((name) => !records.some((record) => record.name === name && isPastTheLimit(record)))
    .map((name) => ({
      rule: "boros/decision-record-length",
      where: PATH_OF_THE_CONSTANTS,
      problem: `${name} is on the list of records allowed past the limit of lines, and is no longer past it.`,
      fix: "Take it off DECISION_RECORDS_LONGER_THAN_THE_LIMIT: the list only shrinks.",
    }));
  return [...tooLong, ...noLongerTooLong];
}
