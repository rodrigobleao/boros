import {
  type Actor,
  type After,
  type CommandId,
  type CommandMeta,
  findFirstRefusedNameInAfter,
  type Place,
  type Plan,
  type StreamCommand,
  type StreamId,
  type Tier,
} from "@boros/kernel";
import { type CommandResult, handleCommand } from "./handle-command.ts";
import type { Application, WorkTransaction } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";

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
  };

/**
 * What a request asks of its stream: to carry out the steps it brings, or to plan them first. Up to
 * which tier its change enters the trunk by itself is the word of whoever asks, said with the
 * request. boros never says it of a request of its own: such a request names none, whatever it brought.
 * Where a request was asked is said, like what it rests on, of one that boros plans.
 */
export function commandOf({ intent, steps, evidence, askedIn, ...said }: Brought, by: Actor): StreamCommand {
  const { after } = said;
  const autonomy = by.kind === "system" ? undefined : said.autonomy;
  return steps
    ? { type: "PlanStream", intent, plan: steps, autonomy, after }
    : { type: "OpenStream", intent, evidence, autonomy, askedIn, after };
}

type Recorder = Pick<Application, "clock" | "ids" | "policy">;
type Requester = { readonly project: ProjectConfig; readonly actor: Actor };

export function envelopeOf(app: Recorder, asker: Requester, id: CommandId): CommandMeta {
  return {
    id,
    organization: asker.project.organization,
    project: asker.project.id,
    actor: asker.actor,
    issuedAt: app.clock.now(),
  };
}

export type RequestResult = CommandResult | { readonly kind: "after_refused"; readonly name: StreamId };

export async function recordRequest(
  app: Recorder,
  tx: WorkTransaction,
  asker: Requester,
  command: CommandId,
  request: Brought & { readonly stream: StreamId },
): Promise<RequestResult> {
  const { stream, after } = request;
  if (after !== undefined) {
    const { organization, id: project } = asker.project;
    const streamsOfProject = new Set(await tx.streamsOf({ organization, project }));
    const name = findFirstRefusedNameInAfter(after, stream, streamsOfProject);
    if (name !== undefined) return { kind: "after_refused", name };
  }
  const asked = commandOf(request, asker.actor);
  return handleCommand(app, tx, envelopeOf(app, asker, command), stream, asked);
}
