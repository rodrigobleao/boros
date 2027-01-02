import { type Instant, InstantSchema, MAX_SUMMARY_CHARS, MS_PER_MINUTE, type Postponed } from "@boros/kernel";
import type { z } from "zod";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { oneLine } from "../shared/text.ts";
import { tellWhetherModelIsMissing } from "./missing-model.ts";
import type { RunEnding, RunLimits, RunReport, RunRequest } from "./run-contract.ts";
import { recordThatAgentBegins, refuseRunToldToEnd } from "./start-of-agent.ts";

/**
 * What the two kinds of work that an agent does have in common: a run of a step and a review of a
 * change are both asked of a runtime, found again when they already happened, limited by the
 * policy, and put off when the runtime cannot take them.
 */

/**
 * A runtime that refuses work and names an instant that already passed is asked again after this
 * long, so a mistaken answer becomes one request a minute instead of a loop.
 */
const SHORTEST_POSTPONEMENT_MS = MS_PER_MINUTE;

/** What ends a text that was cut, so that the next agent to read it knows there was more. */
const CUT_MARK = " [cut]";

/** Cuts a text to a length, with a mark where it was cut. */
export function clipTo(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - CUT_MARK.length)}${CUT_MARK}`;
}

export function clip(text: string): string {
  return clipTo(text, MAX_SUMMARY_CHARS);
}

export function cutAgentWordsWithoutKeys(words: string, maxChars = MAX_SUMMARY_CHARS): string {
  return clipTo(replaceLinesThatHoldKeys(words), maxChars);
}

/**
 * How many of the problems of an answer that failed its schema are told. Three say what to fix,
 * and the reason of an event holds a few hundred characters: more would be cut in the middle.
 */
const MAX_TOLD_ISSUES = 3;

/** What a problem with an empty path is about. */
const WHOLE_ANSWER = "the answer as a whole";

function fieldOf(path: readonly PropertyKey[]): string {
  return path.length === 0 ? WHOLE_ANSWER : path.map(String).join(".");
}

export type ProblemOfAnswer = Readonly<Pick<z.core.$ZodIssue, "path" | "message">>;

/**
 * Why an answer that failed its schema was refused: the sentence that says so, and which fields
 * were wrong and how, so that whoever is asked again knows what to answer differently.
 */
export function refusalOf(opening: string, error: { readonly issues: readonly ProblemOfAnswer[] }): string {
  const told = error.issues
    .slice(0, MAX_TOLD_ISSUES)
    .map((issue) => `${fieldOf(issue.path)} (${issue.message})`);
  const untold = error.issues.length - told.length;
  const listed = untold > 0 ? [...told, `and ${untold} more`] : told;
  return cutAgentWordsWithoutKeys(`${opening} What was wrong: ${listed.join("; ")}.`);
}

/**
 * Until when to wait for a runtime: the instant it gave when it is still to come, but never later
 * than the longest hold of the policy from now, since a limit may be lifted before the instant a
 * runtime named. Otherwise a pause, which is the interval of the policy when the runtime said
 * nothing at all.
 */
export function waitUntil(app: Pick<Application, "clock" | "policy">, told: Instant | undefined): Instant {
  const now = app.clock.now();
  if (told === undefined) return InstantSchema.parse(now + app.policy.quota.retryMinutes * MS_PER_MINUTE);
  const longest = now + app.policy.quota.longestHoldMinutes * MS_PER_MINUTE;
  return InstantSchema.parse(told > now ? Math.min(told, longest) : now + SHORTEST_POSTPONEMENT_MS);
}

/**
 * What the stream is told of work that its runtime put off: until when, why, and the model when the
 * runtime refused for that model alone.
 */
export function postponedBy(
  app: Pick<Application, "clock" | "policy">,
  ending: Extract<RunEnding, { readonly kind: "postponed" }>,
): Postponed {
  const { why, until, model } = ending;
  return { kind: "postponed", why: cutAgentWordsWithoutKeys(why), until: waitUntil(app, until), model };
}

/**
 * What a run in a project may touch: what the installation allows, with the repository of the
 * project kept out of reach. An agent reads the history through its workspace and never writes it:
 * the commits of a stream are made by boros, and so is every move of the trunk.
 */
export function isolationFor(
  { isolation, knownPlaces }: Pick<Application, "isolation" | "knownPlaces">,
  project: ProjectConfig,
): Pick<RunRequest, "isolation" | "knownPlaces"> {
  const protectedPaths = [...new Set([...isolation.protectedPaths, project.repository])];
  return { isolation: { ...isolation, protectedPaths }, knownPlaces };
}

export function nameSessionCutShort({ ending, session }: RunReport): Pick<RunReport, "session"> {
  return ending.kind === "failed" && session !== undefined ? { session } : {};
}

export function limitsOf(app: Pick<Application, "policy">): RunLimits {
  return {
    costUsd: app.policy.budget.runUsd,
    timeoutMs: app.policy.budget.runMinutes * MS_PER_MINUTE,
  };
}

/**
 * Whether a runtime opened for a run that was started, said as a trouble of that runtime. One that
 * did not open fails no work of its own: its runs wait, as for a runtime out of quota, and whoever
 * runs boros is the one who can mend it. The trouble is over at the next run that opens it. What the
 * system said comes from a program, over as many lines as it wrote: the trouble is one short line.
 */
function tellOpening(app: Pick<Application, "troubles">, runtime: string, ending: RunEnding): void {
  const subject = subjectThatMayWorkAgain(`the runtime ${runtime}`);
  const unopened = ending.kind === "postponed" && ending.unopened === true;
  app.troubles.tell(
    subject,
    unopened
      ? [clip(`The runtime ${runtime} could not be opened, and its runs wait: ${oneLine(ending.why)}`)]
      : [],
  );
}

/**
 * The report of the work that an effect asked for, unless it already happened. If the process died
 * while an agent worked, the work is found again here and waited for: `request` is not even built,
 * so its workspace is not touched and nothing is paid twice. A report found again is passed on and
 * tells nothing: it says how the runtime was when the run started, not how it is now.
 */
export async function reportOf(
  app: Application,
  pending: PendingEffect,
  request: () => Promise<RunRequest>,
): Promise<RunReport> {
  const earlier = await findReportOfEarlierRun(app, pending);
  if (earlier !== undefined) return earlier;
  await refuseRunToldToEnd(app, pending);
  return startRunOfEffect(app, pending, await request());
}

export async function startRunOfEffect(
  app: Application,
  pending: PendingEffect,
  request: RunRequest,
): Promise<RunReport> {
  await recordThatAgentBegins(app, pending);
  return startRunAndTellOpening(app, request);
}

export function findReportOfEarlierRun(
  app: Pick<Application, "runtime">,
  { stream, id }: PendingEffect,
): Promise<RunReport | undefined> {
  return app.runtime.resume({ stream, id });
}

export async function startRunAndTellOpening(
  app: Pick<Application, "policy" | "runtime" | "troubles">,
  asked: RunRequest,
): Promise<RunReport> {
  const report = await app.runtime.start(asked);
  tellOpening(app, asked.route.runtime, report.ending);
  tellWhetherModelIsMissing(app, asked.route, report.ending);
  return report;
}
