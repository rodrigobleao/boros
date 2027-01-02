import {
  countWithNoun,
  describeRedTrunkToOwner,
  oneLine,
  type RefusedUpdate,
  type StartOfBoros,
  type WorkSummary,
  withoutTerminalSequences,
} from "@boros/application";
import { MAX_SUMMARY_CHARS, totalTokens } from "@boros/kernel";
import { SHORT_COMMIT_CHARS } from "../constants.ts";
import { visibleLinesPrinted } from "../history/history.ts";
import { earlierRunShown } from "../history/history-words.ts";
import { costShown, looksShown, shortened, tokensShown } from "../shared/format.ts";
import { describeRefusedMove } from "../updates/refused-update.ts";
import { listLinesOfReadings } from "./summary-readings.ts";
import { listLinesOfSignals } from "./summary-signals.ts";
import { listLinesOfWeeks } from "./summary-weeks.ts";
import { listLinesOfWaitsInSummary } from "./waiting-for-owner.ts";
import { showWhyParked } from "./why-parked.ts";

/** How much of what a stream was asked for a line shows: a request may be a paragraph, and a line is not. */
const INTENT_SHOWN_CHARS = 80;

/** What stands where the rest of a request was. */
const CUT_MARK = "...";

const instant = (at: number) => new Date(at).toISOString();

/** A section: its title, then its lines indented, or one line that says nothing is in it. */
function section(title: string, empty: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [`${title}: ${empty}`] : [`${title}:`, ...lines.map((line) => `  ${line}`)];
}

/**
 * The first sentence of what was asked, or its first line when that ends sooner, as a request that
 * came with a title has one. As much of it as a line holds.
 */
function about(intent: string): string {
  const [sentence = ""] = intent.trim().split(/(?<=\.)\s|\n/);
  const shown = sentence.trim();
  return shown.length <= INTENT_SHOWN_CHARS ? shown : `${shown.slice(0, INTENT_SHOWN_CHARS)}${CUT_MARK}`;
}

const named = (stream: string, intent: string | undefined) =>
  intent === undefined ? stream : `${stream} (${about(intent)})`;

const short = (commit: string | undefined) => commit?.slice(0, SHORT_COMMIT_CHARS) ?? "none";

/** The command that lets into the trunk the commit that a stream keeps, and no other commit. */
const letIn = (stream: string, head: string | undefined) =>
  head === undefined ? `boros authorize ${stream}` : `boros authorize ${stream} --commit ${head}`;

function describeTrunkAfterEntry(trunk: WorkSummary["merged"][number]["trunk"]): string {
  switch (trunk.kind) {
    case "green":
      return `trunk green after it${withoutTerminalSequences(earlierRunShown(trunk.standsOn))}`;
    case "red":
      return `trunk red after it, gate ${withoutTerminalSequences(oneLine(trunk.gate))}`;
    case "unread":
      return "trunk not read after it";
  }
}

function showVersionAndCommit({ version, commit }: StartOfBoros): string {
  return `${version}, commit ${commit === undefined ? "unknown" : short(commit)}`;
}

function showRefusedUpdate({ at, said, ...move }: RefusedUpdate): string[] {
  const refusal = `${instant(at)}  ${describeRefusedMove(move)}`;
  if (move.stage === "putBack") return [`${refusal}.`];
  const lines = visibleLinesPrinted(said);
  if (lines.length === 0) return [`${refusal}. It said nothing.`];
  const opening = move.stage === "rehearsal" || move.stage === "trial" ? "It said" : "The last it said";
  return [`${refusal}. ${opening}:`, ...lines];
}

function showInstallation({ running, starts, refusedUpdates }: WorkSummary["installation"]): string[] {
  const started = starts.map((start) => `${instant(start.at)}  ${showVersionAndCommit(start)}`);
  return [
    `boros that runs: ${running === undefined ? "no start is recorded" : `${showVersionAndCommit(running)}, since ${instant(running.at)}`}`,
    ...section("starts of boros", "none", started),
    ...section("updates of boros that were refused", "none", refusedUpdates.flatMap(showRefusedUpdate)),
  ];
}

/** A summary as a person reads it, from top to bottom. What was consumed is the total of the window, with the looks. */
export function summaryLines(found: WorkSummary): string[] {
  const { since, until } = found.window;
  const merged = found.merged.map(
    (each) =>
      `${named(each.stream, each.intent)}  commit ${short(each.commit)}, ${describeTrunkAfterEntry(each.trunk)}${each.changedNothing ? ": the request already held, nothing was changed" : ""}`,
  );
  const stopped = found.stopped.map(
    (each) =>
      `${named(each.stream, each.intent)}  ${each.reason}: ${shortened(showWhyParked(each.detail, each.gatePrinted), MAX_SUMMARY_CHARS)}`,
  );
  const above = found.aboveAutonomy.flatMap((each) => [
    `${named(each.stream, each.intent)}  head ${short(each.head)}, tier ${each.tier ?? "none"}: ${each.detail}`,
    `  to let it in: ${letIn(each.stream, each.head)}`,
  ]);
  const divided = found.divided.map(({ stream, intent, parts, at }) =>
    withoutTerminalSequences(
      `${named(stream, intent)}  at ${instant(at)} in ${countWithNoun(parts.length, "part")}: ${parts.join("; ")}`,
    ),
  );
  const assumed = found.assumptions.flatMap((each) => [
    named(each.stream, each.intent),
    ...each.assumptions.map((assumption) => `  - ${assumption}`),
  ]);
  const proposed = found.proposed.flatMap((each) => [
    `${named(each.stream, each.intent)}  ${each.reason === undefined ? each.status : `${each.status}, ${each.reason}`}`,
    ...each.evidence.map((fact) => `  - ${withoutTerminalSequences(fact)}`),
  ]);
  const changed = found.checksThatChangedTheirMind.map(
    (each) => `${each.gate}  ${each.times} times, in ${each.streams.join(", ")}`,
  );
  const { usage, sessions } = found.consumed;
  return [
    `summary of ${instant(since)} to ${instant(until)}`,
    ...section("waiting for you", "nothing", listLinesOfWaitsInSummary(found.waitingForOwner)),
    ...section("signals", "none", listLinesOfSignals(found)),
    ...section("weekly readings", "none", listLinesOfWeeks(found.weeklyReadings)),
    ...section("daily readings", "none", listLinesOfReadings(found.readings)),
    ...section("reached the trunk", "nothing", merged),
    ...found.checksThatRefuseTheTrunk.map(describeRedTrunkToOwner),
    ...section("stopped", "nothing", stopped),
    ...section("ended above what its request lets into the trunk", "nothing", above),
    ...section("divided into streams of their own, which is no failure", "nothing", divided),
    ...section("taken for granted by the planners", "nothing", assumed),
    ...section("asked by boros itself, and what each request rests on", "nothing", proposed),
    ...section("checks that refused and then passed when asked again", "none", changed),
    ...showInstallation(found.installation),
    `looks: ${looksShown(found.looks)}`,
    `consumed: ${tokensShown(totalTokens(usage))} tokens, ${costShown(usage.costMicroUsd)}, in ${sessions} sessions`,
  ];
}
