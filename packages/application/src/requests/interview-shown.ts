import {
  addUsage,
  type CommitId,
  dollarsAndCents,
  NO_USAGE,
  type Route,
  type RunUsage,
  totalTokens,
} from "@boros/kernel";
import { countWithNoun } from "../shared/text.ts";
import type { InterviewPageSource, InterviewSource } from "./interview-answer.ts";
import type { InterviewCheck } from "./interview-checks.ts";
import type { GuessedCostOfUnits } from "./interview-cost.ts";
import { describeCutFields } from "./interview-cut-shown.ts";
import {
  type FittedInterviewAnswer,
  type InterviewImprovement,
  type InterviewPoint,
  type InterviewUnit,
  orderPointsByCostOfChange,
} from "./interview-fitting.ts";
import type { InterviewAnswerEntry, InterviewId } from "./interview-home.ts";
import {
  showWordsOnOneLine,
  writeEntryUnderMark,
  writeFactOfAnswer,
  writeNamesInOneFact,
  writeSentencesAsList,
} from "./interview-words-shown.ts";

type PassedCheck = Extract<InterviewCheck, { readonly kind: "passed" }>;

export type InterviewToShow = {
  readonly check: PassedCheck;
  readonly interview: InterviewId;
  readonly commitRead: CommitId;
  readonly route: Route;
  readonly usageOfRuns: readonly RunUsage[];
  readonly research: { readonly kind: InterviewAnswerEntry["research"]["kind"] };
  readonly expectedCost?: GuessedCostOfUnits | undefined;
  readonly goesOnFrom?: InterviewAnswerEntry["goesOnFrom"];
};

type PartOfText = { readonly heading: string; readonly lines: readonly string[] };

const LINE_END = "\n";
const BLANK_LINE = "\n\n";

const COST_OF_CHANGE_IN_WORDS: Readonly<Record<InterviewPoint["change"], string>> = {
  "one-way": "one-way, it cannot be undone",
  costly: "costly",
  cheap: "cheap",
};

const EARLIER_ANSWER_IN_WORDS = {
  correction: "corrects the answer",
  next_stage: "is the next stage after the answer",
} as const;

function writePageThatSaysIt({ address, quote }: InterviewPageSource): string[] {
  return [writeFactOfAnswer("rests on page", address), writeFactOfAnswer("quote", quote)];
}

function writeSource(source: InterviewSource, wasNotFound: boolean): string[] {
  switch (source.kind) {
    case "judgment":
      return [`rests on: judgment${wasNotFound ? ", since the source it named was not found" : ""}`];
    case "code":
    case "rule": {
      const line = source.line === undefined ? "" : `:${source.line}`;
      return [
        `${writeFactOfAnswer(`rests on ${source.kind}`, source.path)}${line}`,
        writeFactOfAnswer("quote", source.quote),
      ];
    }
    case "page":
      return writePageThatSaysIt(source);
  }
}

function writeWhatWasUnderstood({ asks, understood, said }: FittedInterviewAnswer): PartOfText {
  const settled = writeSentencesAsList(said);
  const lines = [`  kind of work: ${asks}`, `  ${writeFactOfAnswer("as boros read it", understood)}`];
  if (settled.length > 0) lines.push("  settled by the command itself, and no choice of boros:", ...settled);
  return { heading: "What was understood", lines };
}

function writeWhatOthersDo({ check, research }: InterviewToShow): PartOfText {
  const { answer, marketEntriesNotFound } = check;
  const entries = answer.market.flatMap(({ id, does, source }) =>
    writeEntryUnderMark(id, [writeFactOfAnswer("does", does), ...writePageThatSaysIt(source)]),
  );
  const lines = research.kind === "made" ? entries : ["  No research was made.", ...entries];
  if (marketEntriesNotFound > 0) {
    const leftOut = countWithNoun(marketEntriesNotFound, "more thing");
    lines.push(`  Left out, since the page or its words were not found: ${leftOut} that others do.`);
  }
  if (lines.length === 0) lines.push("  Research was made, and it found nothing of what others do.");
  return { heading: "What others do", lines };
}

function writeImprovement(improvement: InterviewImprovement, wasSourceNotFound: boolean): string[] {
  const { id, asked, better, reason, source, cost, replaces, statements, unit } = improvement;
  return writeEntryUnderMark(id, [
    writeFactOfAnswer("asked", asked),
    writeFactOfAnswer("better", better),
    writeFactOfAnswer("reason", reason),
    ...writeSource(source, wasSourceNotFound),
    writeFactOfAnswer("costs", cost),
    ...writeNamesInOneFact("replaces", replaces),
    ...statements.map((statement) => writeFactOfAnswer("it would be", statement)),
    ...(unit === undefined ? [] : [writeFactOfAnswer("in the unit", unit)]),
  ]);
}

function writeWhatCouldBeBetter({ answer, improvementsWithSourceNotFound }: PassedCheck): PartOfText {
  const { improvements, examined } = answer;
  const lines =
    improvements.length === 0
      ? ["  Nothing better was found."]
      : ["  None of this is in the work until the owner takes it."];
  for (const improvement of improvements) {
    lines.push(...writeImprovement(improvement, improvementsWithSourceNotFound.includes(improvement.id)));
  }
  if (examined.length > 0) lines.push("  examined, and why it stays:", ...writeSentencesAsList(examined));
  return { heading: "What could be better", lines };
}

function writeWhatWasDecided({ answer, pointsWithSourceNotFound }: PassedCheck): PartOfText {
  const lines = orderPointsByCostOfChange(answer.decided).flatMap((decided) => {
    const { id, point, taken, reason, source, change } = decided;
    return writeEntryUnderMark(id, [
      writeFactOfAnswer("point", point),
      writeFactOfAnswer("taken", taken),
      writeFactOfAnswer("reason", reason),
      `to change it later: ${COST_OF_CHANGE_IN_WORDS[change]}`,
      ...writeSource(source, pointsWithSourceNotFound.includes(id)),
    ]);
  });
  return { heading: "What was decided", lines };
}

function writeWhatIsUnsettled({ unsettled }: FittedInterviewAnswer): PartOfText {
  const lines = unsettled.flatMap(({ what, why, taken }, index) =>
    writeEntryUnderMark(`${index + 1}.`, [
      writeFactOfAnswer("open", what),
      writeFactOfAnswer("why", why),
      writeFactOfAnswer("taken meanwhile", taken),
    ]),
  );
  return { heading: "What is unsettled", lines };
}

function writeStages({ stages }: FittedInterviewAnswer): PartOfText {
  const lines = stages.flatMap(({ id, name, ends, why }) =>
    writeEntryUnderMark(id, [
      writeFactOfAnswer("stage", name),
      writeFactOfAnswer("when it ends", ends),
      writeFactOfAnswer("why it comes there", why),
    ]),
  );
  return { heading: "The stages", lines };
}

function writeUnit({ name, why, holds, after }: InterviewUnit, index: number, holdsMany: boolean): string[] {
  return writeEntryUnderMark(`${index + 1}.`, [
    writeFactOfAnswer("unit", name),
    writeFactOfAnswer("why", why),
    ...writeNamesInOneFact("holds", holds),
    ...(holdsMany ? ["to look at first: it holds many points, and takes much for granted"] : []),
    ...writeNamesInOneFact("comes after", after),
  ]);
}

function writeWorkAndItsCost({ check, expectedCost }: InterviewToShow): PartOfText[] {
  const { answer, unitsWithManyPoints } = check;
  const { stages, units } = answer;
  if (units.length === 0) {
    const lines = ["  The answer has no unit, so there is no work in it to accept."];
    return [{ heading: "This answer cannot be accepted", lines }];
  }
  const parts = [
    writeStages(answer),
    {
      heading: stages.length === 0 ? "The units" : "The units of the first stage",
      lines: units.flatMap((unit, index) => writeUnit(unit, index, unitsWithManyPoints.includes(unit.name))),
    },
  ];
  if (expectedCost === undefined) return parts;
  const cost = `${dollarsAndCents(expectedCost.costMicroUsd)} for ${countWithNoun(units.length, "unit")}`;
  const basis = `the median cost of ${expectedCost.mergedStreams} merged streams of the project, for each unit`;
  return [
    ...parts,
    { heading: "What it is expected to cost", lines: [`  A guess: ${cost}.`, `  It is ${basis}.`] },
  ];
}

function describeConsumption(usageOfRuns: readonly RunUsage[]): string {
  const usage = usageOfRuns.reduce(addUsage, NO_USAGE);
  const consumed = `${countWithNoun(totalTokens(usage), "token")}, ${dollarsAndCents(usage.costMicroUsd)}, in ${countWithNoun(usageOfRuns.length, "run")}`;
  const isPartUnknown = usageOfRuns.some(({ notKnown }) => notKnown);
  return isPartUnknown ? `at least ${consumed}, since a part of it is not known` : consumed;
}

function writeWhereAnswerComesFrom(shown: InterviewToShow): PartOfText {
  const { interview, commitRead, route, usageOfRuns, goesOnFrom } = shown;
  const by = [route.runtime, route.model, route.effort, route.variant].filter((name) => name !== undefined);
  const facts = [
    ...(goesOnFrom === undefined
      ? []
      : [writeFactOfAnswer(EARLIER_ANSWER_IN_WORDS[goesOnFrom.kind], goesOnFrom.answer)]),
    writeFactOfAnswer("id", interview),
    `commit read: ${commitRead}`,
    `answered by: ${by.map(showWordsOnOneLine).join(" ")}`,
    `consumed: ${describeConsumption(usageOfRuns)}`,
  ];
  return { heading: "This answer", lines: facts.map((fact) => `  ${fact}`) };
}

export function writeInterviewAsText(shown: InterviewToShow): string {
  const { answer } = shown.check;
  const behaviour = answer.behaviour.flatMap(({ id, statement }) =>
    writeEntryUnderMark(id, [showWordsOnOneLine(statement)]),
  );
  const parts = [
    writeWhatWasUnderstood(answer),
    { heading: "How it will be", lines: behaviour },
    writeWhatOthersDo(shown),
    writeWhatCouldBeBetter(shown.check),
    writeWhatWasDecided(shown.check),
    writeWhatIsUnsettled(answer),
    { heading: "What is out", lines: writeSentencesAsList(answer.out) },
    ...writeWorkAndItsCost(shown),
    { heading: "What was cut", lines: describeCutFields(answer.cutFields) },
    writeWhereAnswerComesFrom(shown),
  ];
  const written = parts
    .filter(({ lines }) => lines.length > 0)
    .map(({ heading, lines }) => `${heading}${BLANK_LINE}${lines.join(LINE_END)}`);
  return `${written.join(BLANK_LINE)}${LINE_END}`;
}
