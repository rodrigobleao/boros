import {
  type Effect,
  EffectIdSchema,
  type Instant,
  InstantSchema,
  MAX_SUMMARY_CHARS,
  MS_PER_MINUTE,
  type RunOutcome,
  type StreamCommand,
} from "@boros/kernel";
import { briefOf } from "./brief.ts";
import type { Application, PendingEffect, WorkspaceRef } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import type { RunEnding, RunReport, RunRequest } from "./run-contract.ts";

type RunEffect = Extract<Effect, { kind: "ExecuteRun" }>;

/**
 * A runtime that refuses work and names an instant that already passed is asked again after this
 * long, so a mistaken answer becomes one request a minute instead of a loop.
 */
const SHORTEST_POSTPONEMENT_MS = MS_PER_MINUTE;

/** What ends a text that was cut, so that the next agent to read it knows there was more. */
const CUT_MARK = " [cut]";

function clip(text: string): string {
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  return `${text.slice(0, MAX_SUMMARY_CHARS - CUT_MARK.length)}${CUT_MARK}`;
}

/**
 * Until when the stream waits: the instant the runtime gave when it is still to come, and otherwise
 * a pause, which is the interval of the policy when the runtime said nothing at all.
 */
function waitUntil(app: Pick<Application, "clock" | "policy">, told: Instant | undefined): Instant {
  const now = app.clock.now();
  if (told === undefined) return InstantSchema.parse(now + app.policy.quota.retryMinutes * MS_PER_MINUTE);
  return told > now ? told : InstantSchema.parse(now + SHORTEST_POSTPONEMENT_MS);
}

function outcomeOf(app: Pick<Application, "clock" | "policy">, ending: RunEnding): RunOutcome {
  switch (ending.kind) {
    case "succeeded":
      return { kind: "succeeded", summary: clip(ending.summary) };
    case "failed":
      return { kind: "failed", why: clip(ending.why) };
    case "postponed":
      return { kind: "postponed", why: clip(ending.why), until: waitUntil(app, ending.until) };
  }
}

/** What the round of setup of a run is called: the name of the run, marked. */
const SETUP_SUFFIX = "-setup";

/**
 * Makes the workspace ready for the run with the commands of the project. A run in a workspace that
 * could not be made ready would fail for a reason that is not its own, so this fails the effect.
 */
async function setUp(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  workspace: WorkspaceRef,
): Promise<void> {
  if (project.setup.length === 0) return;
  const ref = { stream: pending.stream, id: EffectIdSchema.parse(`${pending.id}${SETUP_SUFFIX}`) };
  const { setup: gates, environment } = project;
  const outcome = await app.gates.run({ ref, workspace, gates, environment });
  if (outcome.kind === "failed") {
    throw new Error(`The workspace could not be made ready: ${outcome.gate} failed. ${outcome.detail}`);
  }
}

/**
 * The request of a run. A run that goes on from an earlier one keeps what is in the workspace;
 * the first run of a step starts from a clean one.
 */
async function requestOf(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: RunEffect,
): Promise<RunRequest> {
  const { stream } = pending;
  const { step, attempt, title, instructions, intent, steps, route, continues } = effect;
  const workspace = continues
    ? await app.workspaces.reopen(project, stream)
    : await app.workspaces.prepare(project, stream);
  await setUp(app, project, pending, workspace);
  const brief = briefOf({
    intent,
    step,
    steps,
    title,
    instructions,
    gates: project.gates,
    setup: project.setup,
    guidance: app.skills.implement,
    continues,
  });
  return {
    run: { stream, id: pending.id },
    workspace,
    step,
    attempt,
    route,
    instructions,
    brief,
    ...(continues?.session === undefined ? {} : { session: continues.session }),
    limits: {
      costUsd: app.policy.budget.runUsd,
      timeoutMs: app.policy.budget.runMinutes * MS_PER_MINUTE,
    },
    isolation: app.isolation,
    environment: project.environment,
  };
}

/**
 * Carries out a run, unless it already happened. If the process died while a run was under way,
 * the run is found again here and waited for: its workspace is not touched and nothing is paid twice.
 */
export async function carryOutRun(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: RunEffect,
): Promise<StreamCommand> {
  const earlier = await app.runtime.resume({ stream: pending.stream, id: pending.id });
  const report: RunReport =
    earlier ?? (await app.runtime.start(await requestOf(app, project, pending, effect)));
  return {
    type: "ReportRun",
    step: effect.step,
    attempt: effect.attempt,
    outcome: outcomeOf(app, report.ending),
    usage: report.usage,
    ...(report.session === undefined ? {} : { session: report.session }),
  };
}
