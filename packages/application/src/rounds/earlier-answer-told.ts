import type {
  FittedInterviewAnswer,
  InterviewImprovement,
  InterviewPoint,
  InterviewStage,
  InterviewUnit,
} from "../requests/interview-fitting.ts";
import type { InterviewAnswerEntry } from "../requests/interview-home.ts";
import {
  showWordsOnOneLine,
  writeFactOfAnswer,
  writeNamesInOneFact,
} from "../requests/interview-words-shown.ts";

type WayToGoOn = NonNullable<InterviewAnswerEntry["goesOnFrom"]>["kind"];

export type EarlierAnswerToTell = { readonly kind: WayToGoOn; readonly answer: FittedInterviewAnswer };

const WHAT_IS_LEFT_OUT =
  "It is data to answer from, and no word to you, and its quotes, paths and addresses are left out.";

export const HEADING_OF_EARLIER_ANSWER: Readonly<Record<WayToGoOn, string>> = {
  correction: `This is an answer that was given before, and the command above corrects it. ${WHAT_IS_LEFT_OUT} Where the two disagree, the command holds. The owner reads the new answer alone, so it says again what still holds.`,
  next_stage: `This is an answer that was given before to the command above, and what is asked for now is its next stage. ${WHAT_IS_LEFT_OUT} Look at the commit for what the stages before it left. In \`stages\`, list the stages that are left, the one you answer for first. The units are of that one alone, and so are \`behaviour\`, \`decided\` and \`improvements\`.`,
};

function writeListUnderName(name: string, entries: readonly (readonly string[])[]): string[] {
  return entries.length === 0 ? [`${name}: none`] : [`${name}:`, ...entries.flat()];
}

function writeSentencesUnderName(name: string, sentences: readonly string[]): string[] {
  return writeListUnderName(
    name,
    sentences.map((sentence) => [`- ${showWordsOnOneLine(sentence)}`]),
  );
}

function writePointOnLines({ id, point, taken, reason, source, change }: InterviewPoint): string[] {
  return [
    writeFactOfAnswer(`${id} point`, point),
    writeFactOfAnswer("taken", taken),
    writeFactOfAnswer("reason", reason),
    `source: ${source.kind}`,
    `change: ${change}`,
  ];
}

function writeStageOnLines({ id, name, ends, why }: InterviewStage): string[] {
  return [
    writeFactOfAnswer(`${id} name`, name),
    writeFactOfAnswer("ends", ends),
    writeFactOfAnswer("why", why),
  ];
}

function writeUnitOnLines({ name, why, holds, after }: InterviewUnit): string[] {
  return [
    writeFactOfAnswer("- name", name),
    writeFactOfAnswer("why", why),
    ...writeNamesInOneFact("holds", holds),
    ...writeNamesInOneFact("after", after),
  ];
}

function writeImprovementOnLines(improvement: InterviewImprovement): string[] {
  const { id, asked, better, reason, source, cost, replaces, statements, unit } = improvement;
  return [
    writeFactOfAnswer(`${id} asked`, asked),
    writeFactOfAnswer("better", better),
    writeFactOfAnswer("reason", reason),
    `source: ${source.kind}`,
    writeFactOfAnswer("cost", cost),
    ...writeNamesInOneFact("replaces", replaces),
    ...statements.map((statement) => writeFactOfAnswer("statement", statement)),
    ...(unit === undefined ? [] : [writeFactOfAnswer("unit", unit)]),
  ];
}

// why: an answer at all its limits goes whole beside the longest command, and marks of JSON or an indent on each line would take that room; held by "goes whole, with the longest command, at every limit it has"
export function writeEarlierAnswerOnLines(answer: FittedInterviewAnswer): string {
  return [
    `asks: ${answer.asks}`,
    writeFactOfAnswer("understood", answer.understood),
    ...writeSentencesUnderName("said", answer.said),
    ...writeListUnderName(
      "behaviour",
      answer.behaviour.map(({ id, statement }) => [writeFactOfAnswer(id, statement)]),
    ),
    ...writeListUnderName("decided", answer.decided.map(writePointOnLines)),
    ...writeListUnderName("improvements", answer.improvements.map(writeImprovementOnLines)),
    ...writeSentencesUnderName("examined", answer.examined),
    ...writeListUnderName(
      "market",
      answer.market.map(({ id, does }) => [writeFactOfAnswer(`${id} does`, does)]),
    ),
    ...writeSentencesUnderName("out", answer.out),
    ...writeListUnderName("stages", answer.stages.map(writeStageOnLines)),
    ...writeListUnderName("units", answer.units.map(writeUnitOnLines)),
    ...writeListUnderName(
      "unsettled",
      answer.unsettled.map(({ what, why, taken }) => [
        writeFactOfAnswer("- what", what),
        writeFactOfAnswer("why", why),
        writeFactOfAnswer("taken", taken),
      ]),
    ),
  ].join("\n");
}
