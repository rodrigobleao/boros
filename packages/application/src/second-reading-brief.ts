import type { CommitId, StreamId, Tier } from "@boros/kernel";
import {
  ANSWER_OF_WHOLE_READING,
  listStepsWithWhatEachAsked,
  listWhatPlannerTookForGranted,
  type ReviewedStep,
} from "./review-brief.ts";

// why: a longer patch in a brief whose other parts are at their limits would make a run that never starts; held by "parses as a run request with every part of it as long as it may be, and a patch longer than is shown"
export const MAX_SHOWN_PATCH_CHARS = 40_000;

export type SecondReadingBriefInput = {
  readonly stream: StreamId;
  readonly commit: CommitId;
  readonly tier: Tier;
  readonly intent: string;
  readonly steps: readonly ReviewedStep[];
  readonly assumptions: readonly string[];
  readonly patch: string;
  readonly wasReviewed: boolean;
  readonly guidance: string;
};

const FRAME_AFTER_REVIEW =
  "You are reading a change that is already in the trunk of this repository. An earlier review passed it, and you are asked for what that review missed.";

const FRAME_WITHOUT_REVIEW =
  "You are reading a change that is already in the trunk of this repository. Its tier asked for no review, so nobody read it before it entered, and you are asked for what its checks missed.";

const AFTER_THE_FACT =
  "Someone else wrote it. Nothing waits for your answer, and the change stays in the trunk whatever you find: each problem that you name is recorded. You may read and run anything here, and change nothing.";

const WHOLE_CHANGE =
  "Read the whole change, as a first review does, and name every problem that you can show.";

const EMPTY_PATCH =
  "The change changed no file, so there is no patch. Its author said that the trunk already did what was asked: look for a part of the request that it did not do.";

function describeRepositoryAtCommit(stream: StreamId, commit: CommitId): string {
  return `This folder is the repository of the project, with no file checked out. Read it through git, as the change left it: \`git show ${commit}:<path>\` prints a file, \`git grep -n <text> ${commit}\` searches them all, and \`git log -p ${commit}\` shows each commit with its patch, the newest first. The newest ones, whose messages name the stream ${stream}, are this change.`;
}

function showPatchUpToLimit(patch: string, commit: CommitId): string {
  if (patch === "") return EMPTY_PATCH;
  const shown = `The change, as one patch:\n\n${patch.slice(0, MAX_SHOWN_PATCH_CHARS)}`;
  const omittedChars = patch.length - MAX_SHOWN_PATCH_CHARS;
  if (omittedChars <= 0) return shown;
  return `${shown}\n[The patch was cut here, and ${omittedChars} more characters of it are not shown. Read the rest with \`git log -p ${commit}\`.]`;
}

export function secondReadingBriefOf(input: SecondReadingBriefInput): string {
  const { stream, commit, tier, intent, steps, assumptions, patch, wasReviewed, guidance } = input;
  return [
    `${wasReviewed ? FRAME_AFTER_REVIEW : FRAME_WITHOUT_REVIEW} ${AFTER_THE_FACT}`,
    `What the change is for:\n${intent}`,
    `The steps it was meant to carry out, with what each one asked:\n\n${listStepsWithWhatEachAsked(steps)}`,
    listWhatPlannerTookForGranted(assumptions),
    `Its risk tier is ${tier}, and it entered the trunk as ${commit}.`,
    describeRepositoryAtCommit(stream, commit),
    showPatchUpToLimit(patch, commit),
    guidance.trim(),
    WHOLE_CHANGE,
    ANSWER_OF_WHOLE_READING,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
