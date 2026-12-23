import type { Actor, Plan, StreamCommand, Tier } from "@boros/kernel";

/** What a request rests on. Only boros says it, of what it asks of itself. */
export type Resting = { readonly evidence?: string[] | undefined };

/** A request as it reaches its stream: what the one schema of a request says, and what it rests on. */
type Brought = Resting & {
  readonly intent: string;
  readonly steps?: Plan | undefined;
  readonly autonomy?: Tier | undefined;
};

/**
 * What a request asks of its stream: to carry out the steps it brings, or to plan them first. Up to
 * which tier its change enters the trunk by itself is the word of whoever asks, said with the
 * request. boros never says it of a request of its own: such a request names none, whatever it brought.
 */
export function commandOf({ intent, steps, evidence, ...said }: Brought, by: Actor): StreamCommand {
  const autonomy = by.kind === "system" ? undefined : said.autonomy;
  return steps
    ? { type: "PlanStream", intent, plan: steps, autonomy }
    : { type: "OpenStream", intent, evidence, autonomy };
}
