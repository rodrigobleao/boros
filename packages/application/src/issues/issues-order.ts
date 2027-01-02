import {
  type AnswerToOrderBy,
  type Instant,
  type IssueToOrder,
  type OrderOfIssues,
  orderIssuesByPoints,
} from "@boros/kernel";
import { clip } from "../agent/ask-runtime.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { findWorkOfAnswer } from "../reports/issue-answer.ts";
import {
  type AnswerOfIssue,
  type AnswersOfIssues,
  listNewestAnswersOfIssues,
} from "../reports/newest-answers-of-issues.ts";
import { readLooksOfProject } from "../rounds/rounds-of-asking.ts";
import { streamsOf } from "../service/front.ts";
import type { BlockOfIssue, OpenIssue } from "../service/open-issues.ts";
import { listFilesOfOpenStreams } from "./files-of-streams.ts";
import { findStreamsHarmedLately } from "./issues-counts.ts";
import { findIssuesWithStandingAnswer, hasLabelOfProject } from "./issues-due.ts";
import type { OpenIssuesInOrder, ToldOfIssue } from "./issues-order-schema.ts";

type OrdererOfIssues = Pick<
  Application,
  "store" | "clock" | "ids" | "policy" | "openIssues" | "workspaces" | "troubles"
>;

type BlocksOfEachIssue = ReadonlyMap<number, readonly BlockOfIssue[]>;

type IssuesPlaced = Pick<OpenIssuesInOrder, "order" | "keptOut" | "troubles">;

const NOTHING_IN_ORDER: IssuesPlaced = { order: [], keptOut: [], troubles: [] };

const LIST_IS_CUT_SHORT =
  "The project has more open issues than boros lists, and the newest ones are not in the order.";

const nameBlock = ({ number, elsewhere = "" }: BlockOfIssue): string => `${elsewhere}#${number}`;

function tellAnswerToOrderBy(
  standing: AnswerOfIssue | undefined,
  histories: readonly (readonly StoredEvent[])[],
  now: Instant,
): AnswerToOrderBy {
  const said = standing && findWorkOfAnswer(standing.answer);
  if (said?.kind === "no_work_to_do") return said;
  if (said?.kind !== "said") return { kind: "none" };
  const { work, size, files, trouble } = said.work;
  const streamsHarmed = findStreamsHarmedLately(trouble, histories, now).size;
  return {
    kind: "work_to_do",
    work: { kind: work, size, streamsHarmed, files: files.map(({ path }) => path) },
  };
}

function listBlocksOfAnswer(
  standing: AnswerOfIssue | undefined,
  open: ReadonlySet<number>,
): readonly number[] {
  if (standing?.answer.kind !== "worth_doing") return [];
  return standing.answer.comesAfter.filter((number) => open.has(number));
}

async function readBlocksOfEachIssue(
  app: OrdererOfIssues,
  project: ProjectConfig,
  issues: readonly OpenIssue[],
): Promise<BlocksOfEachIssue> {
  const blocks = new Map<number, readonly BlockOfIssue[]>();
  for (const { number } of issues.filter(({ mayBeBlocked }) => mayBeBlocked)) {
    blocks.set(number, await app.openIssues.listBlocksOfIssue(project, number));
  }
  return blocks;
}

function describeTroublesOfOrder({ keptOut, circles }: OrderOfIssues, label: string): string[] {
  const ofCircles = circles.map((circle) => {
    const numbers = circle.map((number) => `#${number}`).join(", ");
    return `The issues ${numbers} block each other at the forge in a circle, and none of them can be taken until one of these blocks is removed.`;
  });
  const ofUnlabelled = keptOut.flatMap(({ number, why }) =>
    why.flatMap((reason) =>
      reason.kind === "blocked_by_unlabelled"
        ? [
            `The issue #${number} is blocked by ${reason.by.join(", ")}, which boros does not take: no issue of its people there carries the label ${label}, so nobody would ever lift the block.`,
          ]
        : [],
    ),
  );
  return [...ofCircles, ...ofUnlabelled];
}

type WhatIsKnownOfIssues = {
  readonly labelled: readonly OpenIssue[];
  readonly open: ReadonlySet<number>;
  readonly blocks: BlocksOfEachIssue;
  readonly answers: AnswersOfIssues;
  readonly histories: readonly (readonly StoredEvent[])[];
  readonly now: Instant;
};

async function readFactsOfEachIssue(
  app: OrdererOfIssues,
  project: ProjectConfig,
  { labelled, open, blocks, answers, histories, now }: WhatIsKnownOfIssues,
): Promise<IssueToOrder[]> {
  const standing = await findIssuesWithStandingAnswer(app, project, { issues: labelled, answers, now });
  return labelled.map(({ number, labels, openedAt }) => {
    const answer = standing.has(number) ? answers.get(number) : undefined;
    const openBlocks = (blocks.get(number) ?? []).filter(({ status }) => status === "open");
    const here = openBlocks.filter(({ elsewhere }) => elsewhere === undefined);
    return {
      number,
      labels,
      openedAt,
      answer: tellAnswerToOrderBy(answer, histories, now),
      blockedAtForge: here.map((block) => block.number),
      blockedByAnswer: listBlocksOfAnswer(answer, open),
      blockedElsewhere: openBlocks.filter(({ elsewhere }) => elsewhere !== undefined).map(nameBlock),
    };
  });
}

function tellIssuesBesidePoints<Placed extends { readonly number: number }>(
  placed: readonly Placed[],
  { labelled, blocks }: WhatIsKnownOfIssues,
): (Placed & ToldOfIssue)[] {
  return placed.flatMap((each) => {
    const notPlanned = (blocks.get(each.number) ?? []).filter(
      ({ status }) => status === "closed_as_not_planned",
    );
    return labelled
      .filter(({ number }) => number === each.number)
      .map(({ title, page }) => ({ ...each, title, page, afterNotPlanned: notPlanned.map(nameBlock) }));
  });
}

async function placeIssuesWithLabel(
  app: OrdererOfIssues,
  project: ProjectConfig,
  label: string,
): Promise<IssuesPlaced> {
  const now = app.clock.now();
  const listed = await app.openIssues.listOpenIssues(project);
  const labelled = listed.issues.filter((issue) => hasLabelOfProject(project, issue));
  const answers = listNewestAnswersOfIssues(await readLooksOfProject(app, project));
  const readings = await streamsOf(app, project);
  const known: WhatIsKnownOfIssues = {
    labelled,
    open: new Set(listed.issues.map(({ number }) => number)),
    blocks: await readBlocksOfEachIssue(app, project, labelled),
    answers,
    histories: readings.map(({ history }) => history),
    now,
  };
  const weights = app.policy.issueOrder;
  const ordered = orderIssuesByPoints({
    issues: await readFactsOfEachIssue(app, project, known),
    streams: await listFilesOfOpenStreams(app, project, readings, answers),
    lastChanges: await app.workspaces.listPathsOfLastChangesOnTrunk(
      project,
      weights.filesInCommon.lastChanges,
    ),
    weights,
    now,
  });
  return {
    order: tellIssuesBesidePoints(ordered.order, known).map((issue, index) => ({
      place: index + 1,
      ...issue,
    })),
    keptOut: tellIssuesBesidePoints(ordered.keptOut, known),
    troubles: [...(listed.isWhole ? [] : [LIST_IS_CUT_SHORT]), ...describeTroublesOfOrder(ordered, label)],
  };
}

export async function orderOpenIssues(
  app: OrdererOfIssues,
  project: ProjectConfig,
): Promise<OpenIssuesInOrder> {
  const weights = app.policy.issueOrder;
  const { issues } = project;
  if (issues?.read === undefined) return { state: { kind: "not_asked" }, ...NOTHING_IN_ORDER, weights };
  try {
    return { state: { kind: "made" }, ...(await placeIssuesWithLabel(app, project, issues.label)), weights };
  } catch (failure) {
    return { state: { kind: "not_made", why: clip(saidBy(failure)) }, ...NOTHING_IN_ORDER, weights };
  }
}
