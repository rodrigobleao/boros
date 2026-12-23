import type { CommandId, EffectId, Instant, StreamId } from "@boros/kernel";
import { CursorSchema, type PlacedEvent } from "../cursor.ts";
import type {
  Awaitable,
  Origin,
  PendingEffect,
  RecordedCommand,
  StoredEvent,
  WorkStore,
  WorkTransaction,
} from "../ports.ts";
import { Turns } from "../turns.ts";

type EffectRow = { readonly pending: PendingEffect; done: boolean; failures: number; retryAt?: Instant };

type Tables = {
  commands: Map<CommandId, RecordedCommand>;
  events: StoredEvent[];
  effects: EffectRow[];
  /** Whether each stream is open, in the order the streams were created. */
  open: Map<StreamId, boolean>;
};

function copyOf(tables: Tables): Tables {
  return {
    commands: new Map(tables.commands),
    events: [...tables.events],
    effects: tables.effects.map((row) => ({ ...row })),
    open: new Map(tables.open),
  };
}

function streamsIn(events: readonly StoredEvent[], origin?: Origin): StreamId[] {
  const first = new Map<StreamId, StoredEvent>();
  for (const event of events) if (!first.has(event.meta.stream)) first.set(event.meta.stream, event);
  const belongs = ({ meta }: StoredEvent) =>
    !origin || (meta.organization === origin.organization && meta.project === origin.project);
  return [...first.values()].filter(belongs).map((event) => event.meta.stream);
}

/** The place of an event is how many events were recorded up to it: the log in memory is one list. */
function placed(events: readonly StoredEvent[]): PlacedEvent[] {
  return events.map((event, index) => ({ cursor: CursorSchema.parse(index + 1), event }));
}

function transactionOver(draft: Tables): WorkTransaction {
  const effect = (id: EffectId) => {
    const row = draft.effects.find((candidate) => candidate.pending.id === id);
    if (!row) throw new Error(`There is no effect ${id}.`);
    return row;
  };
  return {
    hasCommand: (id) => draft.commands.has(id),
    recordCommand: (command) => {
      if (draft.commands.has(command.meta.id)) throw new Error(`The command ${command.meta.id} is recorded.`);
      draft.commands.set(command.meta.id, command);
    },
    eventsOf: (stream) => draft.events.filter((event) => event.meta.stream === stream),
    append: (events) => {
      for (const event of events) {
        const { stream, sequence } = event.meta;
        const taken = draft.events.some((e) => e.meta.stream === stream && e.meta.sequence === sequence);
        if (taken) throw new Error(`The stream ${stream} already has an event at ${sequence}.`);
        draft.events.push(event);
        draft.open.set(stream, true);
      }
    },
    setOpen: (stream, open) => {
      if (draft.open.has(stream)) draft.open.set(stream, open);
    },
    openStreams: () => [...draft.open].filter(([, open]) => open).map(([stream]) => stream),
    enqueue: (effects) => {
      for (const pending of effects) draft.effects.push({ pending, done: false, failures: 0 });
    },
    pendingEffects: () =>
      draft.effects
        .filter((row) => !row.done)
        .map(({ pending, retryAt }) => (retryAt === undefined ? pending : { ...pending, retryAt })),
    completeEffect: (id) => {
      effect(id).done = true;
    },
    countEffectFailure: (id) => {
      const row = effect(id);
      row.failures += 1;
      return row.failures;
    },
    postponeEffect: (id, until) => {
      effect(id).retryAt = until;
    },
    streams: () => streamsIn(draft.events),
    streamsOf: (origin) => streamsIn(draft.events, origin),
    eventsAfter: ({ organization, project }, after, limit) =>
      placed(draft.events)
        .filter(({ cursor, event: { meta } }) => cursor > after && meta.organization === organization)
        .filter(({ event }) => event.meta.project === project)
        .slice(0, limit),
    lastCursor: () => CursorSchema.parse(draft.events.length),
  };
}

/**
 * A store that keeps everything in memory, for tests of the application. It passes the same contract
 * suite as the store on disk, which is what makes it a fair substitute.
 */
export class MemoryStore implements WorkStore {
  private tables: Tables = { commands: new Map(), events: [], effects: [], open: new Map() };
  private readonly turns = new Turns();

  transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return this.turns.take(async () => {
      const draft = copyOf(this.tables);
      const value = await work(transactionOver(draft));
      this.tables = draft;
      return value;
    });
  }

  close(): void {}

  /** Every event of every stream, for assertions. */
  allEvents(): readonly StoredEvent[] {
    return this.tables.events;
  }

  eventsOf(stream: StreamId): StoredEvent[] {
    return this.tables.events.filter((event) => event.meta.stream === stream);
  }
}
