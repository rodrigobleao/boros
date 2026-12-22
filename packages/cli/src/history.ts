import type { Application, ProjectConfig, StoredEvent } from "@boros/application";
import {
  type Finding,
  type Judges,
  type Route,
  type RunUsage,
  type StreamId,
  totalTokens,
} from "@boros/kernel";
import { SHORT_COMMIT_CHARS } from "./constants.ts";
import { costShown, durationShown, tokensShown } from "./format.ts";

/** The end of what a gate printed that a line keeps: enough to see which check failed, not the whole log. */
const GATE_TAIL_CHARS = 300;

/** What is put where a gate's output was cut, so a person knows there was more before it. */
const CUT_MARK = "...";

/** What joins the last lines of a gate's output on the one line. */
const GATE_LINE_JOINER = " / ";

const ESCAPE = "\u001b";
const BELL = "\u0007";

/**
 * What a program writes to colour, move or name a terminal: `ESC [ ... letter`, and `ESC ] ... BEL`.
 * The text of an agent or of a gate is not trusted to command the terminal of whoever reads it.
 */
const TERMINAL_SEQUENCES = new RegExp(
  `${ESCAPE}\\[[0-?]*[ -/]*[@-~]|${ESCAPE}\\][^${BELL}${ESCAPE}]*(?:${BELL}|${ESCAPE}\\\\)?`,
  "g",
);

/** Characters that are not seen and may command a terminal or reorder a line: controls and format marks. */
const UNSEEN = /[\p{Cc}\p{Cf}]/gu;

/** The step a person counts is one more than the index the kernel keeps. */
const FIRST_STEP_NUMBER_OFFSET = 1;

/**
 * Reads the events of a stream of a project. A stream with no events, or one that belongs to another
 * organization or project, is not found: undefined.
 */
export async function eventsOfStream(
  app: Application,
  project: ProjectConfig,
  stream: StreamId,
): Promise<readonly StoredEvent[] | undefined> {
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  const first = history[0]?.meta;
  if (!first || first.organization !== project.organization || first.project !== project.id) return undefined;
  return history;
}

/** Free text as one line: every run of white space, line breaks included, becomes one space. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Text that only shows: without the sequences that command a terminal, and without what is left of them. */
function harmless(text: string): string {
  return text.replace(TERMINAL_SEQUENCES, "").replace(UNSEEN, "");
}

/** The end of what a gate printed, its last lines joined on one line. */
function gateTail(detail: string): string {
  // Colours go first, so that the end that is kept is measured in what is shown.
  const printed = detail.replace(TERMINAL_SEQUENCES, "");
  const cut = printed.length > GATE_TAIL_CHARS;
  const lines = (cut ? printed.slice(-GATE_TAIL_CHARS) : printed)
    .split(/[\r\n]+/)
    .map(oneLine)
    .filter((line) => line !== "");
  // The first line of a cut tail is probably half a line: it is not shown as if it were whole.
  const whole = cut && lines.length > 1 ? lines.slice(1) : lines;
  return `${cut ? `${CUT_MARK} ` : ""}${whole.join(GATE_LINE_JOINER)}`;
}

/** A count with what it counts, which is one thing or several. */
function counted(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

function short(commit: string): string {
  return commit.slice(0, SHORT_COMMIT_CHARS);
}

function stepShown(step: number, attempt: number): string {
  return `step ${step + FIRST_STEP_NUMBER_OFFSET}, attempt ${attempt}`;
}

function routeShown(route: Route): string {
  return [route.runtime, route.model, route.effort, route.variant].filter(Boolean).join(" ");
}

function judgesShown(judges: Judges): string {
  const parts = [];
  if (judges.checks.length > 0) parts.push(`checks ${judges.checks.join(", ")}`);
  if (judges.tests.length > 0) parts.push(`tests ${judges.tests.join(", ")}`);
  return parts.join("; ");
}

function findingShown(finding: Finding): string {
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  return `${where} ${oneLine(finding.problem)}`;
}

function consumed(usage: RunUsage): string {
  const tokens = `${tokensShown(totalTokens(usage))} tokens`;
  return `consumed ${[tokens, costShown(usage.costMicroUsd), durationShown(usage.durationMs)].join(", ")}`;
}

function until(instant: number): string {
  return new Date(instant).toISOString();
}

/** What an event says, in words, without when it happened and without what its session consumed. */
function said(event: StoredEvent["body"]): string {
  switch (event.type) {
    case "StreamOpened":
      return `stream opened: ${oneLine(event.intent)}`;
    case "PlanningStarted":
      return `planning started by ${routeShown(event.route)}`;
    case "PlanningFailed":
      return `planning failed: ${oneLine(event.why)}`;
    case "PlanningPostponed":
      return `planning postponed, ${event.runtime} until ${until(event.until)}: ${oneLine(event.why)}`;
    case "StreamPlanned":
      return `stream planned in ${counted(event.plan.length, "step")}: ${oneLine(event.intent)}`;
    case "RunStarted":
      return `run started, ${stepShown(event.step, event.attempt)}, by ${routeShown(event.route)}`;
    case "RunSucceeded":
      return `run succeeded, ${stepShown(event.step, event.attempt)}: ${oneLine(event.summary)}`;
    case "RunFailed":
      return `run failed, ${stepShown(event.step, event.attempt)}: ${oneLine(event.why)}`;
    case "RunPostponed":
      return `run postponed, ${stepShown(event.step, event.attempt)}, ${event.runtime} until ${until(event.until)}: ${oneLine(event.why)}`;
    case "GatesPassed":
      return `gates passed (${event.purpose})`;
    case "GatesFailed":
      return `gates failed (${event.purpose}), gate ${event.gate}: ${gateTail(event.detail)}`;
    case "GatesAskedAgain":
      return `gates failed (${event.purpose}), gate ${event.gate}, asked again: ${gateTail(event.detail)}`;
    case "StepRetryGranted":
      return `retry granted, ${stepShown(event.step, event.attempt)}, after ${event.feedback.kind}${event.rescue ? ", handed to the rescue" : ""}`;
    case "StepSealed":
      return `step ${event.step + FIRST_STEP_NUMBER_OFFSET} sealed at ${short(event.commit)}`;
    case "ChangeAssessed": {
      const size = `${counted(event.files, "file")}, ${counted(event.lines, "line")}`;
      const reviewer = event.reviewer ? `, reviewer ${routeShown(event.reviewer)}` : "";
      const judges = event.judges ? `, judges ${judgesShown(event.judges)}` : "";
      return `change assessed at ${short(event.head)}, tier ${event.tier}, ${size}${reviewer}${judges}: ${oneLine(event.because)}`;
    }
    case "ReviewPassed":
      return `review passed, round ${event.round}`;
    case "ReviewRejected":
      return `review rejected, round ${event.round}: ${event.findings.map(findingShown).join("; ")}`;
    case "ReviewFailed":
      return `review failed, round ${event.round}: ${oneLine(event.why)}`;
    case "ReviewPostponed":
      return `review postponed, round ${event.round}, ${event.runtime} until ${until(event.until)}: ${oneLine(event.why)}`;
    case "StreamRebased":
      return `stream rebased to ${short(event.head)}`;
    case "StreamMerged":
      return `stream merged at ${short(event.commit)}`;
    case "StreamStopping":
      return `stream stopping: ${oneLine(event.why)}`;
    case "WorkStopped":
      return "work stopped";
    case "StreamParked":
      return `stream parked, ${event.reason}: ${oneLine(event.detail)}`;
    case "StreamResumed":
      return "stream resumed";
    case "StreamAuthorized":
      return `stream authorized at ${short(event.head)}`;
  }
}

/** What the session behind an event consumed, when the event carries it. */
function usageOf(event: StoredEvent["body"]): RunUsage | undefined {
  switch (event.type) {
    case "PlanningFailed":
    case "PlanningPostponed":
    case "StreamPlanned":
    case "RunSucceeded":
    case "RunFailed":
    case "RunPostponed":
    case "ReviewPassed":
    case "ReviewRejected":
    case "ReviewFailed":
    case "ReviewPostponed":
    case "WorkStopped":
      return event.usage;
    default:
      return undefined;
  }
}

/**
 * One line per event, in the order given: when it happened, what it says, and what its session
 * consumed. Nothing of a line can command the terminal it is written to.
 */
export function historyLines(history: readonly StoredEvent[]): string[] {
  return history.map(({ meta, body }) => {
    const usage = usageOf(body);
    const tail = usage ? `  (${consumed(usage)})` : "";
    return `${until(meta.occurredAt)}  ${harmless(said(body))}${tail}`;
  });
}
