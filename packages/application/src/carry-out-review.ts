import { type Answer, type Effect, type Finding, FindingsSchema, type ReviewOutcome } from "@boros/kernel";
import { clip, clipTo, isolationFor, limitsOf, reportOf, waitUntil } from "./ask-runtime.ts";
import { lastFindings } from "./history.ts";
import type { Application, PendingEffect } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import { reviewBriefOf } from "./review-brief.ts";
import {
  REVIEW_VERDICT_JSON_SCHEMA,
  type ReviewVerdict,
  ReviewVerdictSchema,
  type RunEnding,
  type RunRequest,
} from "./run-contract.ts";

type ReviewEffect = Extract<Effect, { kind: "ReviewChange" }>;

/** The sizes that a finding is cut to before it becomes an event. They are the limits of the kernel. */
const MAX_FINDINGS = 10;
const MAX_FINDING_CHARS = 600;
const MAX_PATH_CHARS = 400;

function cut(finding: ReviewVerdict["findings"][number]): Finding {
  return {
    path: finding.path.slice(0, MAX_PATH_CHARS),
    ...(finding.line === undefined ? {} : { line: finding.line }),
    problem: clipTo(finding.problem, MAX_FINDING_CHARS),
    evidence: clipTo(finding.evidence, MAX_FINDING_CHARS),
  };
}

const NO_VERDICT = "The reviewer ended without the verdict that was asked.";
const NO_FINDING = "The reviewer rejected the change and named no problem.";

/**
 * What the reviewer answered, read as a verdict. Only findings send work back, so a rejection that
 * names no problem cannot be acted on. It is not an approval either: it is a review without a
 * verdict, and the change is read again.
 */
function verdictOf(answer: unknown): ReviewOutcome {
  const read = ReviewVerdictSchema.safeParse(answer);
  if (!read.success) return { kind: "failed", why: NO_VERDICT };
  if (read.data.verdict === "approve") return { kind: "approved" };
  const kept = FindingsSchema.safeParse(read.data.findings.slice(0, MAX_FINDINGS).map(cut));
  return kept.success ? { kind: "rejected", findings: kept.data } : { kind: "failed", why: NO_FINDING };
}

/** What the review concluded. A review that could not be done is never an approval. */
function outcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): ReviewOutcome {
  switch (ending.kind) {
    case "answered":
      return verdictOf(ending.answer);
    case "failed":
      return { kind: "failed", why: clip(ending.why) };
    case "postponed":
      return { kind: "postponed", why: clip(ending.why), until: waitUntil(app, ending.until) };
  }
}

async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: ReviewEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const workspace = await app.workspaces.locate(project, stream);
  const earlier = await app.store.transaction(async (tx) => lastFindings(await tx.eventsOf(stream)));
  const opening = reviewBriefOf({
    intent: effect.intent,
    steps: effect.steps,
    tier: effect.tier,
    trunk: project.trunk,
    gates: project.gates,
    guidance: app.skills.review,
    earlier,
    judges: effect.judges,
    flaked: effect.flaked,
  });
  return {
    run: { stream, id: pending.id },
    purpose: "review",
    workspace,
    step: effect.steps.length - 1,
    attempt: effect.round,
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
  const report = await reportOf(app, pending, () => requestOf(app, project, pending, effect));
  await app.workspaces.prepare(project, pending.stream);
  return { type: "ReportReview", outcome: outcomeOf(app, report.ending), usage: report.usage };
}
