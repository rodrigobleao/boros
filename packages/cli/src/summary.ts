import { type Application, type ProjectConfig, summaryOf, type WorkSummary } from "@boros/application";
import { InstantSchema, MS_PER_DAY, totalTokens } from "@boros/kernel";
import { costShown, tokensShown } from "./format.ts";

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

const named = (stream: string, intent: string | undefined) =>
  intent === undefined ? stream : `${stream} (${intent})`;

/** A summary as a person reads it, from top to bottom. */
export function summaryLines(found: WorkSummary): string[] {
  const { since, until } = found.window;
  const merged = found.merged.map((each) => `${named(each.stream, each.intent)}  commit ${each.commit}`);
  const stopped = found.stopped.map(
    (each) => `${named(each.stream, each.intent)}  ${each.reason}: ${each.detail}`,
  );
  const waiting = found.waiting.map(
    (each) =>
      `${named(each.stream, each.intent)}  head ${each.head ?? "none"}, tier ${each.tier ?? "none"}: ${each.detail}`,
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
