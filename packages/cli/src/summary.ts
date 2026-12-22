import { type Application, type ProjectConfig, summaryOf, type WorkSummary } from "@boros/application";
import { InstantSchema, MS_PER_DAY, totalTokens } from "@boros/kernel";
import { SHORT_COMMIT_CHARS } from "./constants.ts";
import { costShown, tokensShown } from "./format.ts";

/** How much of what a stream was asked for a line shows: a request may be a paragraph, and a line is not. */
const INTENT_SHOWN_CHARS = 80;

/** What stands where the rest of a request was. */
const CUT_MARK = "...";

/** The summary of the work of a project over the last days, read from its events. */
export async function summary(app: Application, project: ProjectConfig, days: number): Promise<WorkSummary> {
  const now = InstantSchema.parse(app.clock.now());
  const since = InstantSchema.parse(Math.max(0, now - days * MS_PER_DAY));
  const histories = await app.store.transaction(async (tx) => {
    const all = [];
    const origin = { organization: project.organization, project: project.id };
    for (const stream of await tx.streamsOf(origin)) all.push(await tx.eventsOf(stream));
    return all;
  });
  return summaryOf(histories, since, now);
}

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

/** A summary as a person reads it, from top to bottom. */
export function summaryLines(found: WorkSummary): string[] {
  const { since, until } = found.window;
  const merged = found.merged.map(
    (each) => `${named(each.stream, each.intent)}  commit ${short(each.commit)}`,
  );
  const stopped = found.stopped.map(
    (each) => `${named(each.stream, each.intent)}  ${each.reason}: ${each.detail}`,
  );
  const waiting = found.waiting.map(
    (each) =>
      `${named(each.stream, each.intent)}  head ${short(each.head)}, tier ${each.tier ?? "none"}: ${each.detail}`,
  );
  const assumed = found.assumptions.flatMap((each) => [
    named(each.stream, each.intent),
    ...each.assumptions.map((assumption) => `  - ${assumption}`),
  ]);
  const changed = found.checksThatChangedTheirMind.map(
    (each) => `${each.gate}  ${each.times} times, in ${each.streams.join(", ")}`,
  );
  const { usage, sessions } = found.consumed;
  return [
    `summary of ${instant(since)} to ${instant(until)}`,
    ...section("reached the trunk", "nothing", merged),
    ...section("stopped", "nothing", stopped),
    ...section("waiting to be let in", "nothing", waiting),
    ...section("taken for granted by the planners", "nothing", assumed),
    ...section("checks that refused and then passed when asked again", "none", changed),
    `consumed: ${tokensShown(totalTokens(usage))} tokens, ${costShown(usage.costMicroUsd)}, in ${sessions} sessions`,
  ];
}
