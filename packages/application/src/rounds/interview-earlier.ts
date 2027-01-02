import type { Application } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { InterviewId, InterviewRead } from "../requests/interview-home.ts";
import { showWordsOnOneLine } from "../requests/interview-words-shown.ts";
import type { CommandOfInterview } from "./interview-runs.ts";

const FEWEST_STAGES_WITH_A_NEXT = 2;
const NOTHING_WAS_ASKED = "Nothing was asked.";

export type InterviewToAnswer =
  | { readonly kind: "command"; readonly interview: InterviewId; readonly command: string }
  | {
      readonly kind: "correction";
      readonly interview: InterviewId;
      readonly command: string;
      readonly earlier: InterviewId;
    }
  | { readonly kind: "next_stage"; readonly interview: InterviewId; readonly earlier: InterviewId };

type InterviewThatGoesOn = Exclude<InterviewToAnswer, { readonly kind: "command" }>;

type SettledCommandOfInterview =
  | { readonly kind: "settled"; readonly asked: CommandOfInterview }
  | { readonly kind: "unanswered"; readonly why: string };

function goOnFromEarlierAnswer(
  toAnswer: InterviewThatGoesOn,
  read: InterviewRead,
): SettledCommandOfInterview {
  const { interview, earlier } = toAnswer;
  const id = showWordsOnOneLine(earlier);
  const refuseToGoOn = (why: string) => ({
    kind: "unanswered" as const,
    why: `${why} ${NOTHING_WAS_ASKED}`,
  });
  switch (read.kind) {
    case "none":
      return refuseToGoOn(`This project has no interview with the id ${id}.`);
    case "unanswered":
      return refuseToGoOn(`The interview ${id} gave no answer, so there is nothing to go on from.`);
    case "unreadable":
      return refuseToGoOn(`An answer is kept under the id ${id}, and this boros cannot read it.`);
    case "readable": {
      const { commandAsTyped, checked } = read.answer;
      const goesOnFrom = { kind: toAnswer.kind, interview: earlier, answer: checked.answer };
      if (toAnswer.kind === "correction") {
        return { kind: "settled", asked: { interview, command: toAnswer.command, earlier: goesOnFrom } };
      }
      if (checked.answer.stages.length < FEWEST_STAGES_WITH_A_NEXT) {
        return refuseToGoOn(`No stage is left after the one that the answer ${id} already holds.`);
      }
      return { kind: "settled", asked: { interview, command: commandAsTyped, earlier: goesOnFrom } };
    }
  }
}

export async function settleCommandOfInterview(
  { store }: Pick<Application, "store">,
  project: ProjectConfig,
  toAnswer: InterviewToAnswer,
): Promise<SettledCommandOfInterview> {
  if (toAnswer.kind === "command") {
    const { interview, command } = toAnswer;
    return { kind: "settled", asked: { interview, command } };
  }
  const { earlier } = toAnswer;
  const read = await store.transaction((tx) => tx.interviewOf(originOfProject(project), earlier));
  return goOnFromEarlierAnswer(toAnswer, read);
}
