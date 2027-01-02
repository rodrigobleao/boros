import {
  type Answer,
  type DiagnosisOutcome,
  type Effect,
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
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
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import { briefSessionThatOnlyReads } from "../briefs/past-limit-told.ts";
import { listHeldGates } from "../gates/gate-request.ts";
import { failedAttempts } from "../log/history.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { diagnoseBriefOf } from "./diagnose-brief.ts";
import { DIAGNOSIS_JSON_SCHEMA, DiagnosisAnswerSchema } from "./diagnosis-answer.ts";

type DiagnoseEffect = Extract<Effect, { kind: "DiagnoseStep" }>;

const NO_DIAGNOSIS = "The diagnosis ended without the answer that was asked.";

/** What was answered, read as a diagnosis and cut to the sizes of one. */
function diagnosisOf(answer: unknown): DiagnosisOutcome {
  const read = DiagnosisAnswerSchema.safeParse(answer);
  if (!read.success) return { kind: "failed", why: refusalOf(NO_DIAGNOSIS, read.error) };
  return {
    kind: "diagnosed",
    cause: cutAgentWordsWithoutKeys(read.data.cause, MAX_DIAGNOSIS_CAUSE_CHARS),
    evidence: cutAgentWordsWithoutKeys(read.data.evidence, MAX_DIAGNOSIS_EVIDENCE_CHARS),
    advice: cutAgentWordsWithoutKeys(read.data.advice, MAX_DIAGNOSIS_ADVICE_CHARS),
    ...reportPartOfBorosNamedIn(read.data),
  };
}

function outcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): DiagnosisOutcome {
  switch (ending.kind) {
    case "answered":
      return diagnosisOf(ending.answer);
    case "failed":
      return { kind: "failed", why: cutAgentWordsWithoutKeys(ending.why) };
    case "postponed":
      return postponedBy(app, ending);
    case "invalid_request":
      return { kind: "invalid_request", why: cutAgentWordsWithoutKeys(ending.why) };
  }
}

/**
 * The request of a diagnosis. It reads the workspace as the last run left it, with the failed work
 * in it, and its runtime gives it no tool that writes.
 */
async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: DiagnoseEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const { step, steps, title, instructions, intent, feedback } = effect;
  const workspace = await app.workspaces.locate(project, stream);
  const attempts = await app.store.transaction(async (tx) => failedAttempts(await tx.eventsOf(stream), step));
  const opening = diagnoseBriefOf({
    intent,
    step,
    steps,
    title,
    instructions,
    gates: listHeldGates(project),
    guidance: app.skills.diagnose,
    feedback,
    attempts,
  });
  return {
    run: { stream, id: pending.id },
    purpose: "diagnose",
    workspace,
    step,
    attempt: effect.attempt,
    route: effect.route,
    instructions,
    ...briefSessionThatOnlyReads(opening, effect),
    limits: limitsOf(app),
    ...isolationFor(app, project),
    environment: project.environment,
    access: "read",
    answer: DIAGNOSIS_JSON_SCHEMA,
  };
}

/**
 * Has a step that keeps failing diagnosed, unless the diagnosis already happened, and reports what
 * it found. The workspace is left as it is: whoever tries the step next starts from a clean one,
 * and a stream that stops here is taken up again from the work that failed.
 */
export async function carryOutDiagnosis(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: DiagnoseEffect,
): Promise<Answer> {
  const report = await reportOf(app, pending, () => requestOf(app, project, pending, effect));
  return {
    type: "ReportDiagnosis",
    outcome: outcomeOf(app, report.ending),
    usage: report.usage,
    ...nameSessionCutShort(report),
  };
}
