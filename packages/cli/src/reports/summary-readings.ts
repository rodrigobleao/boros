import { countWithNoun, type WorkSummary } from "@boros/application";
import { cutVisibleTextToLine, describeSignalAndItsStreams } from "./summary-signals.ts";

type ReadingOfSummary = WorkSummary["readings"][number];
export type FindingOfSummary = Omit<
  Extract<ReadingOfSummary, { readonly kind: "read" }>["findings"][number],
  "signals"
>;

const CERTAINTY_IN_WORDS: Readonly<Record<FindingOfSummary["certainty"], string>> = {
  certain: "certain",
  guess: "a guess",
};

const OWNER_OF_CAUSE_IN_WORDS: Readonly<Record<FindingOfSummary["belongsTo"], string>> = {
  request: "in the request",
  plan: "in the plan",
  project_code: "in the code of the project",
  boros: "in boros",
  outside: "outside the project and boros",
};

function listWhatMendsCause({ mended, proposal }: FindingOfSummary): string[] {
  switch (mended.kind) {
    case "stream":
      return [`mended already by the stream ${mended.stream}`];
    case "commit":
      return [`mended already by the commit ${cutVisibleTextToLine(mended.commit)}`];
    case "none":
      if (proposal === undefined) return ["nothing mends it yet, and nothing is proposed"];
      return [
        `proposal, a ${proposal.size} change: ${cutVisibleTextToLine(proposal.change)}`,
        `number that should move: ${cutVisibleTextToLine(proposal.number)}`,
      ];
  }
}

export function listLinesOfFinding(finding: FindingOfSummary): string[] {
  const { certainty, belongsTo, cause, streams, happened, quote, mayBeWrong } = finding;
  const judgement = `${CERTAINTY_IN_WORDS[certainty]}, ${OWNER_OF_CAUSE_IN_WORDS[belongsTo]}`;
  const details = [
    `what happened: ${cutVisibleTextToLine(happened)}`,
    `quote: ${cutVisibleTextToLine(quote)}`,
    ...listWhatMendsCause(finding),
    `why it may be wrong: ${cutVisibleTextToLine(mayBeWrong)}`,
  ];
  return [
    `  - cause, ${judgement}: ${cutVisibleTextToLine(cause)}  (${streams.join(", ")})`,
    ...details.map((detail) => `    ${detail}`),
  ];
}

function listLinesOfReading(reading: ReadingOfSummary): string[] {
  const days = `${new Date(reading.since).toISOString()} to ${new Date(reading.until).toISOString()}`;
  switch (reading.kind) {
    case "quiet":
      return [`${days}  0 new signals, ${reading.known} known, 0 findings: no agent was asked`];
    case "read":
      return [
        `${days}  ${countWithNoun(reading.signals.length, "new signal")}, ${reading.known} known, ${countWithNoun(reading.findings.length, "finding")}`,
        ...reading.findings.flatMap(listLinesOfFinding),
        ...reading.unexplained.map((signal) => `  - not explained: ${describeSignalAndItsStreams(signal)}`),
      ];
  }
}

export function listLinesOfReadings(readings: WorkSummary["readings"]): string[] {
  return readings.flatMap(listLinesOfReading);
}
