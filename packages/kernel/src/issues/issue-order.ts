import type { IssueOrderWeights } from "../policy/issue-order-weights.ts";
import { matchesAny } from "../shared/glob.ts";
import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { MS_PER_WEEK } from "../shared/units.ts";
import {
  findCircles,
  followNumbers,
  type IssueWithBlocks,
  leaveOutAnswersThatCloseCircle,
  listNextNumbers,
  type NumbersOfEachIssue,
  turnBlocksAround,
} from "./blocks-of-issues.ts";
import type { KindOfIssueWork, SizeOfIssueWork } from "./work-of-issue.ts";

const LABEL_BEFORE_ALL_OTHERS = "p1";
const LABEL_AFTER_ALL_OTHERS = "p3";
export const LABELS_OF_PLACE = [LABEL_BEFORE_ALL_OTHERS, LABEL_AFTER_ALL_OTHERS] as const;

export type WorkOfIssue = {
  readonly kind: KindOfIssueWork;
  readonly size: SizeOfIssueWork;
  readonly streamsHarmed: number;
  readonly files: readonly string[];
};

export const ANSWERS_WITH_NO_WORK_TO_DO = ["needs_decision", "done", "same_as", "out_of_date"] as const;

export type NoWorkToDo = {
  readonly kind: "no_work_to_do";
  readonly said: (typeof ANSWERS_WITH_NO_WORK_TO_DO)[number];
  readonly sameAs?: number | undefined;
};

export type AnswerToOrderBy =
  { readonly kind: "work_to_do"; readonly work: WorkOfIssue } | NoWorkToDo | { readonly kind: "none" };

export type IssueToOrder = IssueWithBlocks & {
  readonly labels: readonly string[];
  readonly openedAt: Instant;
  readonly answer: AnswerToOrderBy;
  readonly blockedElsewhere: readonly string[];
};

export type FilesOfStream = {
  readonly stream: StreamId;
  readonly changed: readonly string[];
  readonly saidToTouch: readonly string[];
};

export type FactsOfOrder = {
  readonly issues: readonly IssueToOrder[];
  readonly streams: readonly FilesOfStream[];
  readonly lastChanges: readonly (readonly string[])[];
  readonly weights: IssueOrderWeights;
  readonly now: Instant;
};

export type PointsOfIssue = {
  readonly points: number;
  readonly ofWork: number;
  readonly ofStreamsHarmed: number;
  readonly ofIssuesLetGoOn: number;
  readonly ofWeeksOpen: number;
  readonly dividedBy: number;
  readonly counted: Omit<WorkOfIssue, "files"> & {
    readonly issuesLetGoOn: number;
    readonly weeksOpen: number;
  };
  readonly inheritedFrom?: number | undefined;
};

export type WhyIssueIsKeptOut =
  | { readonly kind: "no_answer_stands" }
  | NoWorkToDo
  | { readonly kind: "blocked"; readonly by: readonly number[] }
  | { readonly kind: "blocked_by_unlabelled"; readonly by: readonly string[] }
  | { readonly kind: "in_circle"; readonly of: readonly number[] }
  | { readonly kind: "files_in_common"; readonly stream: StreamId; readonly files: readonly string[] };

export type LabelOfPlace = (typeof LABELS_OF_PLACE)[number];

export type IssueInOrder = {
  readonly number: number;
  readonly points: PointsOfIssue;
  readonly placedBy?: LabelOfPlace | undefined;
};
export type IssueKeptOut = {
  readonly number: number;
  readonly points?: PointsOfIssue | undefined;
  readonly why: readonly WhyIssueIsKeptOut[];
};

export type OrderOfIssues = {
  readonly order: readonly IssueInOrder[];
  readonly keptOut: readonly IssueKeptOut[];
  readonly circles: readonly (readonly number[])[];
};

function pointsOfWork({ kind, streamsHarmed }: WorkOfIssue, { work }: IssueOrderWeights): number {
  switch (kind) {
    case "security_flaw":
      return work.securityFlaw;
    case "defect":
      return streamsHarmed > 0 ? work.defectSeen : work.defectNeverSeen;
    case "improvement":
      return work.improvement;
    case "clean_up":
      return work.cleanUp;
  }
}

const countPointsUpToMost = (count: number, { ofEach, most }: IssueOrderWeights["weeksOpen"]): number =>
  Math.min(count * ofEach, most);

function sumPointsOfIssue(
  { openedAt }: IssueToOrder,
  work: WorkOfIssue,
  issuesLetGoOn: number,
  { weights, now }: FactsOfOrder,
): PointsOfIssue {
  const { kind, size, streamsHarmed } = work;
  const weeksOpen = Math.max(0, Math.floor((now - openedAt) / MS_PER_WEEK));
  const parts = {
    ofWork: pointsOfWork(work, weights),
    ofStreamsHarmed: countPointsUpToMost(streamsHarmed, weights.streamsHarmed),
    ofIssuesLetGoOn: countPointsUpToMost(issuesLetGoOn, weights.issuesLetGoOn),
    ofWeeksOpen: countPointsUpToMost(weeksOpen, weights.weeksOpen),
  };
  const dividedBy = weights.dividedBy[size];
  const sum = parts.ofWork + parts.ofStreamsHarmed + parts.ofIssuesLetGoOn + parts.ofWeeksOpen;
  const counted = { kind, size, streamsHarmed, issuesLetGoOn, weeksOpen };
  return { points: sum / dividedBy, ...parts, dividedBy, counted };
}

function compareByPoints(one: IssueInOrder, other: IssueInOrder): number {
  return other.points.points - one.points.points || one.number - other.number;
}

function inheritFromBestBlocked(
  own: PointsOfIssue,
  blocked: readonly number[],
  ownPoints: ReadonlyMap<number, PointsOfIssue>,
): PointsOfIssue {
  const [best] = blocked
    .flatMap((number) => {
      const points = ownPoints.get(number);
      return points === undefined ? [] : [{ number, points }];
    })
    .sort(compareByPoints);
  if (best === undefined || best.points.points <= own.points) return own;
  return { ...own, points: best.points.points, inheritedFrom: best.number };
}

function countPointsOfEveryIssue(
  facts: FactsOfOrder,
  blockers: NumbersOfEachIssue,
): ReadonlyMap<number, PointsOfIssue> {
  const blockedByEach = turnBlocksAround(blockers);
  const listIssuesLetGoOn = (number: number): readonly number[] =>
    [...followNumbers(number, blockedByEach)].filter((each) => each !== number);
  const ownPoints = new Map<number, PointsOfIssue>();
  for (const issue of facts.issues) {
    if (issue.answer.kind !== "work_to_do") continue;
    const count = listIssuesLetGoOn(issue.number).length;
    ownPoints.set(issue.number, sumPointsOfIssue(issue, issue.answer.work, count, facts));
  }
  return new Map(
    [...ownPoints].map(([number, own]) => [
      number,
      inheritFromBestBlocked(own, listIssuesLetGoOn(number), ownPoints),
    ]),
  );
}

function findFilesOfTooManyChanges({ lastChanges, weights }: FactsOfOrder): ReadonlySet<string> {
  const { leftOutAboveShare } = weights.filesInCommon;
  const timesChanged = new Map<string, number>();
  for (const paths of lastChanges) {
    for (const path of new Set(paths)) timesChanged.set(path, (timesChanged.get(path) ?? 0) + 1);
  }
  const tooMany = [...timesChanged].filter(([, times]) => times / lastChanges.length > leftOutAboveShare);
  return new Set(tooMany.map(([path]) => path));
}

function listFilesInCommon(
  { answer }: IssueToOrder,
  streams: readonly FilesOfStream[],
  filesThatCountForNothing: ReadonlySet<string>,
): WhyIssueIsKeptOut[] {
  if (answer.kind !== "work_to_do") return [];
  const files = [...new Set(answer.work.files)].filter((file) => !filesThatCountForNothing.has(file)).sort();
  return streams.flatMap(({ stream, changed, saidToTouch }) => {
    const inCommon = files.filter((file) => changed.includes(file) || matchesAny(saidToTouch, file));
    return inCommon.length === 0 ? [] : [{ kind: "files_in_common", stream, files: inCommon }];
  });
}

function whyAnswerKeepsOut(answer: AnswerToOrderBy): WhyIssueIsKeptOut[] {
  switch (answer.kind) {
    case "none":
      return [{ kind: "no_answer_stands" }];
    case "no_work_to_do":
      return [answer];
    case "work_to_do":
      return [];
  }
}

function whyBlocksKeepOut(
  { number, blockedElsewhere }: IssueToOrder,
  blockers: NumbersOfEachIssue,
  circles: readonly (readonly number[])[],
): WhyIssueIsKeptOut[] {
  const itsBlockers = [...listNextNumbers(number, blockers)];
  const labelled = itsBlockers.filter((blocker) => blockers.has(blocker));
  const unlabelled = itsBlockers.filter((blocker) => !blockers.has(blocker)).map((blocker) => `#${blocker}`);
  const byUnlabelled = [...unlabelled, ...new Set(blockedElsewhere.toSorted())];
  return [
    ...(labelled.length === 0 ? [] : [{ kind: "blocked", by: labelled } as const]),
    ...(byUnlabelled.length === 0 ? [] : [{ kind: "blocked_by_unlabelled", by: byUnlabelled } as const]),
    ...circles
      .filter((circle) => circle.includes(number))
      .map((circle) => ({ kind: "in_circle", of: circle }) as const),
  ];
}

const PLACE_AMONG_OTHERS = 1;
const PLACES_OF_LABELS = { [LABEL_BEFORE_ALL_OTHERS]: 0, [LABEL_AFTER_ALL_OTHERS]: 2 } as const;

const placeOf = ({ placedBy }: IssueInOrder): number =>
  placedBy === undefined ? PLACE_AMONG_OTHERS : PLACES_OF_LABELS[placedBy];

function findLabelOfPlace(labels: readonly string[]): LabelOfPlace | undefined {
  const carried = labels.map((label) => label.trim().toLowerCase());
  return LABELS_OF_PLACE.find((label) => carried.includes(label));
}

export function orderIssuesByPoints(facts: FactsOfOrder): OrderOfIssues {
  const issues = facts.issues.toSorted((one, other) => one.number - other.number);
  const streams = facts.streams.toSorted((one, other) => one.stream.localeCompare(other.stream));
  const blockers = leaveOutAnswersThatCloseCircle(issues);
  const circles = findCircles(blockers);
  const pointsOfEach = countPointsOfEveryIssue(facts, blockers);
  const filesThatCountForNothing = findFilesOfTooManyChanges(facts);
  const order: IssueInOrder[] = [];
  const keptOut: IssueKeptOut[] = [];
  for (const issue of issues) {
    const { number, labels, answer } = issue;
    const points = pointsOfEach.get(number);
    const why = [
      ...whyAnswerKeepsOut(answer),
      ...whyBlocksKeepOut(issue, blockers, circles),
      ...listFilesInCommon(issue, streams, filesThatCountForNothing),
    ];
    if (points === undefined || why.length > 0) keptOut.push({ number, points, why });
    else order.push({ number, points, placedBy: findLabelOfPlace(labels) });
  }
  order.sort((one, other) => placeOf(one) - placeOf(other) || compareByPoints(one, other));
  return { order, keptOut, circles };
}
