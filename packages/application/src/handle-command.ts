import {
  type CommandMeta,
  decide,
  EffectIdSchema,
  EventIdSchema,
  effectsOf,
  eventMetaFor,
  evolve,
  FIRST_SEQUENCE,
  type Rejection,
  SequenceSchema,
  type StreamCommand,
  type StreamEvent,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import { originOf, stateOf } from "./history.ts";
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

/** Gives each new event its envelope, and collects the effects that the events call for. */
function record(
  app: Recorder,
  meta: CommandMeta,
  stream: StreamId,
  history: readonly StoredEvent[],
  before: StreamState,
  happened: readonly StreamEvent[],
): { events: StoredEvent[]; effects: PendingEffect[] } {
  const events: StoredEvent[] = [];
  const effects: PendingEffect[] = [];
  const origin = { organization: meta.organization, project: meta.project };
  let state = before;
  happened.forEach((body, index) => {
    const placement = {
      id: EventIdSchema.parse(app.ids.next()),
      stream,
      sequence: SequenceSchema.parse(history.length + index + FIRST_SEQUENCE),
      occurredAt: app.clock.now(),
    };
    events.push({ meta: eventMetaFor(meta, placement), body });
    state = evolve(state, body);
    for (const effect of effectsOf(state, body)) {
      effects.push({ id: EffectIdSchema.parse(app.ids.next()), stream, origin, effect });
    }
  });
  return { events, effects };
}

/**
 * Takes one command to one stream, inside a transaction of the store. The command, the events it
 * produced and the effects they call for are recorded together, so a crash never leaves one without
 * the others.
 */
export function handleCommand(
  app: Recorder,
  tx: WorkTransaction,
  meta: CommandMeta,
  stream: StreamId,
  command: StreamCommand,
): CommandResult {
  if (tx.hasCommand(meta.id)) return { kind: "duplicate" };
  const history = tx.eventsOf(stream);
  if (belongsElsewhere(history, meta)) {
    tx.recordCommand(meta, stream, "refused");
    return { kind: "refused" };
  }
  const before = stateOf(history);
  const decision = decide(before, command, app.policy);
  if (!decision.ok) {
    tx.recordCommand(meta, stream, "rejected");
    return { kind: "rejected", rejection: decision.refusal };
  }
  const { events, effects } = record(app, meta, stream, history, before, decision.value);
  tx.recordCommand(meta, stream, "accepted");
  tx.append(events);
  tx.enqueue(effects);
  return { kind: "accepted", events };
}
