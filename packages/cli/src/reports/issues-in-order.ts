import { countWithNoun, type OpenIssuesInOrder } from "@boros/application";
import { cutVisibleTextToLine } from "./summary-signals.ts";

type IssuePlaced = OpenIssuesInOrder["order"][number];
type IssueApart = OpenIssuesInOrder["keptOut"][number];
type Points = IssuePlaced["points"];
type Why = IssueApart["why"][number];
type Weights = OpenIssuesInOrder["weights"];
type WhyWithNoWork = Extract<Why, { readonly kind: "no_work_to_do" }>;
type GroupOfWhy = Exclude<Why["kind"], "no_work_to_do"> | WhyWithNoWork["said"];

const MOST_DIGITS_SHOWN = 2;

const NOTHING_WAS_STARTED = "Nothing was started from this order: the owner looks at it first.";

const HEADING_OF_EACH_GROUP: Readonly<Record<GroupOfWhy, string>> = {
  blocked: "blocked by another issue",
  blocked_by_unlabelled: "blocked by an issue that boros does not take",
  in_circle: "in a circle of issues that block each other",
  needs_decision: "waiting for a decision",
  done: "already done",
  same_as: "the same as another",
  out_of_date: "out of date",
  no_answer_stands: "not read yet, or changed since it was read",
  files_in_common: "files in common with a stream at work",
};

const WORK_IN_WORDS: Readonly<Record<Points["counted"]["kind"], string>> = {
  security_flaw: "flaw of security",
  defect: "defect",
  improvement: "improvement",
  clean_up: "clean-up",
};

const LABEL_IN_WORDS: Readonly<Record<NonNullable<IssuePlaced["placedBy"]>, string>> = {
  p1: "before all the others by its label p1",
  p3: "after all the others by its label p3",
};

const writeAmount = (amount: number): string => String(Number(amount.toFixed(MOST_DIGITS_SHOWN)));

const listNumbers = (numbers: readonly number[]): string => numbers.map((number) => `#${number}`).join(", ");

function nameWorkOfPoints({ kind, streamsHarmed }: Points["counted"]): string {
  if (kind !== "defect") return WORK_IN_WORDS[kind];
  return `${WORK_IN_WORDS.defect} ${streamsHarmed === 0 ? "never seen" : "seen"}`;
}

function listPartsCounted({ counted, ofStreamsHarmed, ofIssuesLetGoOn, ofWeeksOpen }: Points): string[] {
  const { streamsHarmed, issuesLetGoOn, weeksOpen } = counted;
  const parts = [
    {
      count: streamsHarmed,
      points: ofStreamsHarmed,
      words: `harmed ${countWithNoun(streamsHarmed, "stream")}`,
    },
    { count: issuesLetGoOn, points: ofIssuesLetGoOn, words: `lets ${issuesLetGoOn} go on` },
    { count: weeksOpen, points: ofWeeksOpen, words: `open for ${countWithNoun(weeksOpen, "week")}` },
  ];
  return parts
    .filter(({ count }) => count > 0)
    .map(({ points, words }) => `+${writeAmount(points)} ${words}`);
}

function describeWhatGavePoints({ points, placedBy }: IssuePlaced): string {
  const { ofWork, dividedBy, counted, inheritedFrom } = points;
  return [
    `${writeAmount(ofWork)} ${nameWorkOfPoints(counted)}`,
    ...listPartsCounted(points),
    dividedBy === 1 ? counted.size : `${counted.size}, divided by ${writeAmount(dividedBy)}`,
    ...(inheritedFrom === undefined ? [] : [`raised to the points of #${inheritedFrom}, which waits for it`]),
    ...(placedBy === undefined ? [] : [LABEL_IN_WORDS[placedBy]]),
  ].join(", ");
}

function listBlocksNotPlanned({ afterNotPlanned }: Pick<IssuePlaced, "afterNotPlanned">): string[] {
  if (afterNotPlanned.length === 0) return [];
  return [
    `    it waited for ${afterNotPlanned.join(", ")}, closed as not planned: the work may lack its base`,
  ];
}

function listLinesOfIssuePlaced(issue: IssuePlaced): string[] {
  const { place, number, title, points } = issue;
  const amount = writeAmount(points.points);
  return [
    `${place}. #${number}  ${cutVisibleTextToLine(title)}  ${amount} ${amount === "1" ? "point" : "points"}`,
    `    ${describeWhatGavePoints(issue)}`,
    ...listBlocksNotPlanned(issue),
  ];
}

function listWhatKeepsOut(why: Why): string[] {
  switch (why.kind) {
    case "blocked":
      return [`by ${listNumbers(why.by)}`];
    case "blocked_by_unlabelled":
      return [`by ${why.by.join(", ")}`];
    case "in_circle":
      return [`the circle: ${listNumbers(why.of)}`];
    case "files_in_common":
      return [`with the stream ${why.stream}: ${why.files.join(", ")}`];
    case "no_work_to_do":
      return why.sameAs === undefined ? [] : [`the same as #${why.sameAs}`];
    case "no_answer_stands":
      return [];
  }
}

const groupOfWhy = (why: Why): GroupOfWhy => (why.kind === "no_work_to_do" ? why.said : why.kind);

function listLinesOfGroup(keptOut: readonly IssueApart[], group: string, heading: string): string[] {
  const ofGroup = keptOut.flatMap((issue) => {
    const why = issue.why.filter((each) => groupOfWhy(each) === group);
    return why.length === 0 ? [] : [{ ...issue, why }];
  });
  if (ofGroup.length === 0) return [];
  return [
    `${heading}: ${ofGroup.length}`,
    ...ofGroup.flatMap(({ number, title, why }) => [
      `  #${number}  ${cutVisibleTextToLine(title)}`,
      ...why.flatMap(listWhatKeepsOut).map((line) => `    ${cutVisibleTextToLine(line)}`),
    ]),
  ];
}

function describeWhetherOrderWasMade({ state, order, keptOut }: OpenIssuesInOrder): string {
  switch (state.kind) {
    case "made":
      return `${countWithNoun(order.length, "issue")} may be taken, the first first; ${keptOut.length} may not`;
    case "not_asked":
      return "there is no order: the file of the project does not have its open issues read, which the key read, in its issues, does";
    case "not_made":
      return `the order could not be made: ${cutVisibleTextToLine(state.why)}`;
  }
}

function listNumbersOfPolicy({
  work,
  streamsHarmed,
  issuesLetGoOn,
  weeksOpen,
  dividedBy,
  filesInCommon,
}: Weights): string[] {
  const upToMost = ({ ofEach, most }: Weights["weeksOpen"]) =>
    `${writeAmount(ofEach)}, up to ${writeAmount(most)}`;
  const { lastChanges, leftOutAboveShare } = filesInCommon;
  return [
    "the numbers used, which are issueOrder in the policy:",
    `  work: flaw of security ${writeAmount(work.securityFlaw)}, defect seen ${writeAmount(work.defectSeen)}, defect never seen ${writeAmount(work.defectNeverSeen)}, improvement ${writeAmount(work.improvement)}, clean-up ${writeAmount(work.cleanUp)}`,
    `  each stream harmed: ${upToMost(streamsHarmed)}`,
    `  each issue that it lets go on: ${upToMost(issuesLetGoOn)}`,
    `  each week open: ${upToMost(weeksOpen)}`,
    `  the sum is divided by: small ${writeAmount(dividedBy.small)}, medium ${writeAmount(dividedBy.medium)}, large ${writeAmount(dividedBy.large)}`,
    `  a file in common counts for nothing when more than ${writeAmount(leftOutAboveShare)} of the last ${lastChanges} changes of the trunk touched it`,
  ];
}

export function listLinesOfIssuesInOrder(told: OpenIssuesInOrder): string[] {
  const { order, keptOut, troubles, weights } = told;
  return [
    describeWhetherOrderWasMade(told),
    ...order.flatMap(listLinesOfIssuePlaced),
    ...Object.entries(HEADING_OF_EACH_GROUP).flatMap(([group, heading]) =>
      listLinesOfGroup(keptOut, group, heading),
    ),
    ...troubles.map(cutVisibleTextToLine),
    NOTHING_WAS_STARTED,
    ...listNumbersOfPolicy(weights),
  ];
}
