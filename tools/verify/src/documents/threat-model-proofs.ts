import type { Finding } from "../finding.ts";

export const THREAT_MODEL_PATH = "docs/threat-model.md";

export type WhatProofsMayName = Readonly<{
  paths: readonly string[];
  jobsOfEachWorkflow: Readonly<Record<string, readonly string[]>>;
}>;

const CELL_SEPARATOR = "|";
const PROOF_HEADING = "Proof";
const NUMBER_HEADING = "#";
const NAMED = /`([^`]+)`/g;
const NAMES_A_JOB = "job ";
const NAMES_A_WORKFLOW = "workflow ";
const WORKFLOW_OF_THE_JOB = /^ of the workflow `([^`]+)`/;

function isNameAmongPaths(name: string, paths: readonly string[]): boolean {
  return paths.some(
    (path) =>
      path === name || path.endsWith(`/${name}`) || path.startsWith(`${name}/`) || path.includes(`/${name}/`),
  );
}

function isNamedThere(proof: string, match: RegExpExecArray, given: WhatProofsMayName): boolean {
  const [whole, name = ""] = match;
  const before = proof.slice(0, match.index);
  if (before.endsWith(NAMES_A_JOB)) {
    const [, workflow = ""] = WORKFLOW_OF_THE_JOB.exec(proof.slice(match.index + whole.length)) ?? [];
    return (given.jobsOfEachWorkflow[workflow] ?? []).includes(name);
  }
  if (before.endsWith(NAMES_A_WORKFLOW)) return Object.hasOwn(given.jobsOfEachWorkflow, name);
  return isNameAmongPaths(name, given.paths);
}

function cellsOf(line: string): string[] {
  return line.split(CELL_SEPARATOR).map((cell) => cell.trim());
}

function firstLineOfTable(lines: readonly string[], index: number): number {
  let first = index;
  while (lines[first - 1]?.startsWith(CELL_SEPARATOR)) first -= 1;
  return first;
}

export function threatModelProofFindings(threatModel: string, given: WhatProofsMayName): Finding[] {
  const lines = threatModel.split("\n");
  return lines.flatMap((line, index) => {
    if (!line.startsWith(CELL_SEPARATOR)) return [];
    const [lineOfHeadings = ""] = lines.slice(firstLineOfTable(lines, index));
    const headings = cellsOf(lineOfHeadings);
    const cells = cellsOf(line);
    const proof = cells[headings.indexOf(PROOF_HEADING)] ?? "";
    return [...proof.matchAll(NAMED)]
      .filter((match) => !isNamedThere(proof, match, given))
      .map((match) => ({
        rule: "boros/threat-model-proof",
        where: `${THREAT_MODEL_PATH}:${index + 1}`,
        problem: `\`${match[1]}\` is given as the proof of threat ${cells[headings.indexOf(NUMBER_HEADING)]} and is not there.`,
        fix: "Name the test, the check or the workflow as the repository has it, or say in the row that the line has no proof.",
      }));
  });
}
