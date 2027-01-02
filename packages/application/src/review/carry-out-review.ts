import {
  type Answer,
  type Effect,
  type Finding,
  FindingsSchema,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  type ReviewOutcome,
} from "@boros/kernel";
import {
  cutAgentWordsWithoutKeys,
  isolationFor,
  limitsOf,
  nameSessionCutShort,
  postponedBy,
  refusalOf,
  reportOf,
} from "../agent/ask-runtime.ts";
import { reportPartOfBorosNamedIn } from "../agent/part-of-boros-answer.ts";
import {
  hasReasonKeptElsewhere,
  REVIEW_VERDICT_JSON_SCHEMA,
  type ReviewVerdict,
  ReviewVerdictSchema,
  type RunEnding,
  type RunRequest,
} from "../agent/run-contract.ts";
import { readCommentRuleOfTrunkGuide } from "../briefs/comment-rule.ts";
import { joinDesignNotesFromTrunk } from "../briefs/design-notes.ts";
import { briefSessionThatOnlyReads } from "../briefs/past-limit-told.ts";
import { listHeldGates } from "../gates/gate-request.ts";
import { changedNothing, lastFindings, lastReviewRefusal } from "../log/history.ts";
import type { Application, PendingEffect, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { readChangeSinceApproval } from "./change-since-approval.ts";
import type { ChangeSinceApproval } from "./change-since-approval-told.ts";
import { reviewBriefOf } from "./review-brief.ts";

type ReviewEffect = Extract<Effect, { kind: "ReviewChange" }>;

type FindingOfReviewer = ReviewVerdict["findings"][number];

function stepOfPlanFoundAgainst(
  { stepAgainstRule }: FindingOfReviewer,
  steps: ReviewEffect["steps"],
): Pick<Finding, "againstStep"> {
  const againstStep = steps.findIndex((_, index) => index + 1 === stepAgainstRule);
  return againstStep === -1 ? {} : { againstStep };
}

function cutFindingToItsLimits(finding: FindingOfReviewer, steps: ReviewEffect["steps"]): Finding {
  return {
    path: finding.path.slice(0, MAX_FINDING_PATH_CHARS),
    ...(finding.line === undefined ? {} : { line: finding.line }),
    problem: cutAgentWordsWithoutKeys(finding.problem, MAX_FINDING_CHARS),
    evidence: cutAgentWordsWithoutKeys(finding.evidence, MAX_FINDING_CHARS),
    ...stepOfPlanFoundAgainst(finding, steps),
    ...(finding.needsCurrentTrunk === true ? { needsCurrentTrunk: true } : {}),
    ...reportPartOfBorosNamedIn(finding),
  };
}

const NO_VERDICT = "The reviewer ended without the verdict that was asked.";
const NO_FINDING = "The reviewer rejected the change and named no problem.";

/**
 * Only findings send work back, so a rejection that names no problem cannot be acted on. It is not an approval either: it is a review without a
 * verdict, and the change is read again.
 */
function readReviewVerdict(answer: unknown, steps: ReviewEffect["steps"]): ReviewOutcome {
  const read = ReviewVerdictSchema.safeParse(answer);
  if (!read.success) return { kind: "failed", why: refusalOf(NO_VERDICT, read.error) };
  const { verdict, findings } = read.data;
  const unresolved = findings.filter((finding) => !hasReasonKeptElsewhere(finding));
  const onlyKeptReasons = findings.length > 0 && unresolved.length === 0;
  if (verdict === "approve" || onlyKeptReasons) return { kind: "approved" };
  const kept = FindingsSchema.safeParse(
    unresolved.slice(0, MAX_FINDINGS).map((finding) => cutFindingToItsLimits(finding, steps)),
  );
  return kept.success ? { kind: "rejected", findings: kept.data } : { kind: "failed", why: NO_FINDING };
}

/** What the review concluded. A review that could not be done is never an approval. */
function concludeReview(
  app: Pick<Application, "clock" | "policy">,
  ending: RunEnding,
  steps: ReviewEffect["steps"],
): ReviewOutcome {
  switch (ending.kind) {
    case "answered":
      return readReviewVerdict(ending.answer, steps);
    case "failed":
      return { kind: "failed", why: cutAgentWordsWithoutKeys(ending.why) };
    case "postponed":
      return postponedBy(app, ending);
    case "invalid_request":
      return { kind: "invalid_request", why: cutAgentWordsWithoutKeys(ending.why) };
  }
}

type ReviewReport = Extract<Answer, { type: "ReportReview" }>;

type ShownToReviewer = Readonly<{
  history: readonly StoredEvent[];
  sinceApproval: ChangeSinceApproval | undefined;
}>;

function nameChangeReadByEndedReview(
  outcome: ReviewOutcome,
  { sinceApproval }: ShownToReviewer,
): Pick<ReviewReport, "changeRead"> {
  if (outcome.kind === "postponed" || outcome.kind === "invalid_request") return {};
  if (sinceApproval === undefined) return { changeRead: { kind: "whole" } };
  return { changeRead: { kind: "since_approval", approved: sinceApproval.approved } };
}

async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: ReviewEffect,
  { history, sinceApproval }: ShownToReviewer,
): Promise<RunRequest> {
  const { stream } = pending;
  const workspace = await app.workspaces.locate(project, stream);
  const opening = reviewBriefOf({
    intent: effect.intent,
    part: effect.part,
    steps: effect.steps,
    designNotes: await joinDesignNotesFromTrunk(app, project, effect.intent),
    assumptions: effect.assumptions,
    tier: effect.tier,
    trunk: project.trunk,
    gates: listHeldGates(project),
    guidance: app.skills.review,
    reviewNotes: project.reviewNotes,
    earlier: lastFindings(history),
    sinceApproval,
    judges: effect.judges,
    flaked: effect.flaked,
    changedNothing: changedNothing(history),
    refused: lastReviewRefusal(history),
    commentRule: await readCommentRuleOfTrunkGuide(app.workspaces, project),
  });
  return {
    run: { stream, id: pending.id },
    purpose: "review",
    workspace,
    step: effect.steps.length - 1,
    attempt: effect.round,
    route: effect.route,
    instructions: opening,
    ...briefSessionThatOnlyReads(opening, effect),
    limits: limitsOf(app),
    ...isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: REVIEW_VERDICT_JSON_SCHEMA,
  };
}

/**
 * Has the change of a stream reviewed, unless the review already happened, and reports what it
 * concluded. Whatever the reviewer left in the workspace is discarded afterwards: what was reviewed
 * is the commit, and the next run goes on from it.
 */
export async function carryOutReview(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: ReviewEffect,
): Promise<Answer> {
  const history = await app.store.transaction((tx) => tx.eventsOf(pending.stream));
  // why: a report found again after a death builds no request, and the log still names what its reviewer was shown; held by "names what its reviewer was given when the process died while the reviewer worked and a later one finds its report"
  const sinceApproval = await readChangeSinceApproval(app, project, history, effect.head);
  const shown = { history, sinceApproval };
  const report = await reportOf(app, pending, () => requestOf(app, project, pending, effect, shown));
  await app.workspaces.clearAndKeepReviewed(project, pending.stream, effect.head);
  const outcome = concludeReview(app, report.ending, effect.steps);
  return {
    type: "ReportReview",
    outcome,
    ...nameChangeReadByEndedReview(outcome, shown),
    usage: report.usage,
    ...nameSessionCutShort(report),
  };
}
