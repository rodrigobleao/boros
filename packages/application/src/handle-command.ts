import {
  type CommandMeta,
  decide,
  EffectIdSchema,
  EffectSchema,
  EventIdSchema,
  effectsAfter,
  eventMetaFor,
  FIRST_SEQUENCE,
  isOpen,
  policyOfStream,
  type Rejection,
  SequenceSchema,
  type StreamCommand,
  type StreamEvent,
  StreamEventSchema,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import type { z } from "zod";
import { openedAs, originOf, stateOf } from "./history.ts";
import type { Application, PendingEffect, StoredEvent, WorkTransaction } from "./ports.ts";

/**
 * What became of a command.
 * - `duplicate`: this command was already received. Nothing happens the second time.
 * - `refused`: the stream belongs to another organization or project.
 * - `rejected`: the rules of the stream said no.
 * - `accepted`: the events were recorded, together with the effects they call for.
 */
export type CommandResult =
  | { readonly kind: "duplicate" }
  | { readonly kind: "refused" }
  | { readonly kind: "rejected"; readonly rejection: Rejection }
  | { readonly kind: "accepted"; readonly events: readonly StoredEvent[] };

type Recorder = Pick<Application, "clock" | "ids" | "policy">;

function belongsElsewhere(history: readonly StoredEvent[], meta: CommandMeta): boolean {
  const origin = originOf(history);
  if (!origin) return false;
  return origin.organization !== meta.organization || origin.project !== meta.project;
}

/** Gives each new event its envelope, and collects the effects that the decision calls for. */
function record(
  app: Recorder,
  meta: CommandMeta,
  stream: StreamId,
  history: readonly StoredEvent[],
  before: StreamState,
  happened: readonly StreamEvent[],
): { events: StoredEvent[]; effects: PendingEffect[]; after: StreamState } {
  const origin = { organization: meta.organization, project: meta.project };
  const events = happened.map((body, index) => {
    const placement = {
      id: EventIdSchema.parse(app.ids.next()),
      stream,
      sequence: SequenceSchema.parse(history.length + index + FIRST_SEQUENCE),
      occurredAt: app.clock.now(),
    };
    return { meta: eventMetaFor(meta, placement), body };
  });
  const calledFor = effectsAfter(before, happened);
  const effects = calledFor.effects.map((effect) => ({
    id: EffectIdSchema.parse(app.ids.next()),
    stream,
    origin,
    effect,
  }));
  return { events, effects, after: calledFor.state };
}

/**
 * What the log of a stream could not give back. The store parses whatever it reads, so an event or
 * an effect that its own schema refuses could be written and never read again, and a pass of the
 * work reads every open stream. Such a value is therefore refused here, before anything of its
 * command is written, and the error is of this kind so that whoever asked can tell it from a store
 * that failed.
 */
export class NotRecorded extends Error {}

/** The fields of a value that its schema refuses, each with the reason. None for a value that is read again. */
function refusedIn(schema: z.ZodType, value: unknown): string[] {
  const read = schema.safeParse(value);
  if (read.success) return [];
  return read.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

/**
 * Refuses a decision that holds an event or an effect that could not be read again, naming the
 * stream, the event or the effect, and the field. The rules of the kernel fit every text in its
 * field. This is the net under them, and it holds also what an adapter hands in.
 */
function mustBeReadable(
  stream: StreamId,
  events: readonly StoredEvent[],
  effects: readonly PendingEffect[],
): void {
  for (const { body } of events) {
    const refused = refusedIn(StreamEventSchema, body);
    if (refused.length > 0) {
      throw new NotRecorded(
        `The stream ${stream} cannot record the event ${body.type}: ${refused.join("; ")}`,
      );
    }
  }
  for (const { effect } of effects) {
    const refused = refusedIn(EffectSchema, effect);
    if (refused.length > 0) {
      throw new NotRecorded(
        `The stream ${stream} cannot ask for the effect ${effect.kind}: ${refused.join("; ")}`,
      );
    }
  }
}

/**
 * Takes one command to one stream, inside a transaction of the store. The command, the events it
 * produced, whether they leave the stream open and the effects they call for are recorded together,
 * so a crash never leaves one without the others. An event or an effect that could not be read
 * again is not written: the command fails with `NotRecorded`, and nothing of it is recorded.
 */
export async function handleCommand(
  app: Recorder,
  tx: WorkTransaction,
  meta: CommandMeta,
  stream: StreamId,
  command: StreamCommand,
): Promise<CommandResult> {
  if (await tx.hasCommand(meta.id)) return { kind: "duplicate" };
  const history = await tx.eventsOf(stream);
  const { type } = command;
  if (belongsElsewhere(history, meta)) {
    await tx.recordCommand({ meta, stream, type, disposition: "refused" });
    return { kind: "refused" };
  }
  const before = stateOf(history);
  // A stream is held to what was said when it was opened: what its request lets into the trunk, and
  // more than the owner asks of the rest, never less, when boros opened it for itself.
  const decision = decide(before, command, policyOfStream(app.policy, openedAs(history)));
  if (!decision.ok) {
    await tx.recordCommand({ meta, stream, type, disposition: "rejected" });
    return { kind: "rejected", rejection: decision.refusal };
  }
  const { events, effects, after } = record(app, meta, stream, history, before, decision.value);
  // Before the first write of this command, so that a refusal leaves nothing of it behind.
  mustBeReadable(stream, events, effects);
  await tx.recordCommand({ meta, stream, type, disposition: "accepted" });
  await tx.append(events);
  // Said with the events, in their transaction: the work reads the open streams only, so a stream
  // that is in the trunk costs it nothing more, and one that is taken up again is found again.
  await tx.setOpen(stream, isOpen(after));
  await tx.enqueue(effects);
  return { kind: "accepted", events };
}
