import {
  type CommitId,
  type Finding,
  kindsOfKeysInText,
  type Place,
  type Route,
  type StreamId,
  type Tier,
} from "@boros/kernel";
import { showLinesLetterByLetter } from "./change-text.ts";
import type { ProjectConfig } from "./project.ts";
import { countWithNoun } from "./text.ts";

export type DefectsInTrunk = {
  readonly stream: StreamId;
  readonly commit: CommitId;
  readonly tier: Tier;
  readonly readBy: Route;
  readonly findings: readonly Finding[];
};

export interface DefectIssues {
  openDefectIssue(project: ProjectConfig, defects: DefectsInTrunk): Promise<Place | undefined>;
}

export type DefectIssueText = { readonly title: string; readonly body: string };

const FIRST_DEFECT_NUMBER = 1;

export function sentenceInPlaceOfKeys(text: string): string | undefined {
  const kinds = kindsOfKeysInText(text);
  if (kinds.length === 0) return undefined;
  return `This text holds a key (${kinds.join(", ")}), so it is not shown here. The log of boros has it.`;
}

function showAgentTextWithoutKeys(text: string): string {
  return sentenceInPlaceOfKeys(text) ?? showLinesLetterByLetter(text);
}

function describeDefect({ path, line, problem, evidence }: Finding, index: number): string[] {
  return [
    `## Defect ${index + FIRST_DEFECT_NUMBER}`,
    showAgentTextWithoutKeys(line === undefined ? path : `${path}:${line}`),
    "What is wrong:",
    showAgentTextWithoutKeys(problem),
    "What shows it:",
    showAgentTextWithoutKeys(evidence),
  ];
}

export function defectIssueTextOf(defects: DefectsInTrunk): DefectIssueText {
  const { stream, commit, tier, readBy, findings } = defects;
  const found = countWithNoun(findings.length, "defect");
  const reader = [readBy.runtime, readBy.model, readBy.effort, readBy.variant].filter(Boolean).join(" ");
  const body = [
    `boros had the change of the stream \`${stream}\` read again after it entered the trunk, and that reading found ${found}.`,
    [`- Commit: ${commit}`, `- Risk tier: ${tier}`, `- Read by: \`${reader}\``].join("\n"),
    ...findings.flatMap(describeDefect),
    "This issue only tells what was found: boros does not take it as a request for work.",
  ].join("\n\n");
  return { title: `A second reading of the stream ${stream} found ${found} in the trunk`, body };
}
