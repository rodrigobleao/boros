import type { Actor, After, Place, Plan, StreamCommand, StreamId, Tier } from "@boros/kernel";

/** What a request rests on. Only boros says it, of what it asks of itself. */
export type Resting = { readonly evidence?: string[] | undefined };

/**
 * Where a request was asked, when that is a place outside boros that has an address, such as an
 * issue. Only whoever reads such a place says it, from what the place itself gave.
 */
export type AskedOutside = { readonly askedIn?: Place | undefined };

/** A request as it reaches its stream: what the one schema of a request says, what it rests on and where it was asked. */
type Brought = Resting &
  AskedOutside & {
    readonly intent: string;
    readonly steps?: Plan | undefined;
    readonly autonomy?: Tier | undefined;
    readonly after?: After | undefined;
    readonly replaces?: StreamId | undefined;
  };

/**
 * What a request asks of its stream: to carry out the steps it brings, or to plan them first. Up to
 * which tier its change enters the trunk by itself is the word of whoever asks, said with the
 * request. boros never says it of a request of its own: such a request names none, whatever it brought.
 * Where a request was asked is said, like what it rests on, of one that boros plans.
 */
export function commandOf({ intent, steps, evidence, askedIn, ...said }: Brought, by: Actor): StreamCommand {
  const { after, replaces } = said;
  const autonomy = by.kind === "system" ? undefined : said.autonomy;
  return steps
    ? { type: "PlanStream", intent, plan: steps, autonomy, after, replaces }
    : { type: "OpenStream", intent, evidence, autonomy, askedIn, after, replaces };
}
