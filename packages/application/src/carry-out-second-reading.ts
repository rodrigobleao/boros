import {
  type Answer,
  type Effect,
  FIRST_ATTEMPT,
  type ReviewOutcome,
  type SecondReadingOutcome,
} from "@boros/kernel";
import { isolationFor, limitsOf, reportOf } from "./ask-runtime.ts";
import { readReviewOutcome } from "./carry-out-review.ts";
import { wasLastAssessedChangeReviewed } from "./history.ts";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { REVIEW_VERDICT_JSON_SCHEMA, type RunRequest } from "./run-contract.ts";
import { secondReadingBriefOf } from "./second-reading-brief.ts";

type ReadingEffect = Extract<Effect, { kind: "ReadMergedChange" }>;

function verdictOfSecondReading(outcome: ReviewOutcome): SecondReadingOutcome {
  switch (outcome.kind) {
    case "approved":
      return { kind: "no_defect_found" };
    case "rejected":
      return { kind: "defects_found", findings: outcome.findings };
    case "failed":
      return { kind: "no_verdict", why: outcome.why };
    case "postponed":
      return outcome;
  }
}

async function requestSecondReading(
  app: Application,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
  effect: ReadingEffect,
): Promise<RunRequest> {
  const { commit, tier, intent, steps, assumptions } = effect;
  const patch = await app.workspaces.patchBroughtIntoTrunk(project, stream, commit);
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const wasReviewed = wasLastAssessedChangeReviewed(history);
  const guidance = app.skills.review;
  const change = { stream, commit, tier, intent, steps, assumptions, patch, wasReviewed };
  const opening = secondReadingBriefOf({ ...change, guidance });
  return {
    run: { stream, id },
    purpose: "review",
    workspace: { stream, path: project.repository },
    step: steps.length - 1,
    attempt: FIRST_ATTEMPT,
    route: effect.route,
    instructions: opening,
    brief: { opening },
    limits: limitsOf(app),
    isolation: isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: REVIEW_VERDICT_JSON_SCHEMA,
  };
}

export async function carryOutSecondReading(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: ReadingEffect,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestSecondReading(app, project, pending, effect));
  const outcome = verdictOfSecondReading(readReviewOutcome(app, report.ending));
  return { type: "ReportSecondReading", outcome, usage: report.usage };
}
