import {
  type CommandMeta,
  decide,
  type Effect,
  EffectIdSchema,
  EffectSchema,
  EventIdSchema,
  effectsAfter,
  eventMetaFor,
  FIRST_SEQUENCE,
  isOpen,
  isOver,
  policyOfStream,
  type Rejection,
  SequenceSchema,
  type StreamCommand,
  type StreamEvent,
  StreamEventSchema,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import { openedAs, originOf } from "./history.ts";
import { logOf, refusedIn } from "./log.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "./ports.ts";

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
    id: EffectIdSchema.parse(
      effect.kind === "Announce" ? app.ids.of(noticeText(origin, stream, effect, history)) : app.ids.next(),
    ),
    stream,
    origin,
    effect,
  }));
  return { events, effects, after: calledFor.state };
}

/** The events that end a stream, each of which calls for a notice. */
const ENDS: ReadonlySet<StreamEvent["type"]> = new Set([
  // unobservable: a stream in the trunk is never taken up again, so no end follows a merge in a history
  "StreamMerged",
  "StreamParked",
]);

/**
 * What a notice tells, from which its id is made: the same end of the same stream gives the same
 * text, however often it is found again after a commit of the store was lost. Which end it is, is
 * counted in ends, not in events: the events recorded on the way back may differ in number, the
 * ends before this one cannot. A stream taken up again that ends again is told under another id.
 */
function noticeText(
  origin: Origin,
  stream: StreamId,
  { ending }: Extract<Effect, { kind: "Announce" }>,
  history: readonly StoredEvent[],
): string {
  return JSON.stringify({
    organization: origin.organization,
    project: origin.project,
    stream,
    // unobservable: one end of one stream has one ending; the text holds it so that it says all the notice tells
    ending,
    ends: history.filter(({ body }) => ENDS.has(body.type)).length,
  });
}

/**
 * What the log of a stream could not give back. The store parses whatever it reads, so an event or
 * an effect that its own schema refuses could be written and never read again, and a pass of the
 * work reads every open stream. Such a value is therefore refused here, before anything of its
 * command is written, and the error is of this kind so that whoever asked can tell it from a store
 * that failed.
 */
export class NotRecorded extends Error {}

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
 * Gives up the notices of a stream that wait to be told, once the end they tell no longer holds:
 * the stream was taken up again, or cancelled. The notices and the work of the other streams stay as they are.
 * Told later they would say nothing, and the notice that waits for its next try would hold back the
 * work of the stream that follows it, which is asked for after it. A merged stream never leaves its
 * end: told what was read of the trunk after it, it keeps the notice that it is in the trunk.
 */
async function giveUpNotices(tx: WorkTransaction, stream: StreamId, before: StreamState): Promise<void> {
  if (before.status === "merged") return;
  for (const { id, stream: of, effect } of await tx.pendingEffects()) {
    if (of === stream && effect.kind === "Announce") await tx.completeEffect(id);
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
  // A stream whose log cannot be read is in a state that takes no command: this one is rejected.
  const { history, state: before } = await logOf(tx, stream);
  const { type } = command;
  if (belongsElsewhere(history, meta)) {
    await tx.recordCommand({ meta, stream, type, disposition: "refused" });
    return { kind: "refused" };
  }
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
  // A parked stream that takes a command, to be taken up again or cancelled, has a notice that
  // tells nothing any more. A merged one takes only what was read of the trunk, and keeps its notice.
  // unobservable: a stream that is not over has no notice waiting; this spares reading the effects at every other command
  if (isOver(before)) await giveUpNotices(tx, stream, before);
  await tx.enqueue(effects);
  return { kind: "accepted", events };
}
