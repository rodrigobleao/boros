import type { CommandId, EffectId, StreamId } from "@boros/kernel";
import type { CommandDisposition, PendingEffect, StoredEvent, WorkStore, WorkTransaction } from "../ports.ts";

type EffectRow = { readonly pending: PendingEffect; done: boolean; failures: number };

type Tables = {
  commands: Map<CommandId, CommandDisposition>;
  events: StoredEvent[];
  effects: EffectRow[];
};

function copyOf(tables: Tables): Tables {
  return {
    commands: new Map(tables.commands),
    events: [...tables.events],
    effects: tables.effects.map((row) => ({ ...row })),
  };
}

function transactionOver(draft: Tables): WorkTransaction {
  const effect = (id: EffectId) => {
    const row = draft.effects.find((candidate) => candidate.pending.id === id);
    if (!row) throw new Error(`There is no effect ${id}.`);
    return row;
  };
  return {
    hasCommand: (id) => draft.commands.has(id),
    recordCommand: (meta, _stream, disposition) => {
      draft.commands.set(meta.id, disposition);
    },
    eventsOf: (stream) => draft.events.filter((event) => event.meta.stream === stream),
    append: (events) => {
      for (const event of events) {
        const { stream, sequence } = event.meta;
        const taken = draft.events.some((e) => e.meta.stream === stream && e.meta.sequence === sequence);
        if (taken) throw new Error(`The stream ${stream} already has an event at ${sequence}.`);
        draft.events.push(event);
      }
    },
    enqueue: (effects) => {
      for (const pending of effects) draft.effects.push({ pending, done: false, failures: 0 });
    },
    pendingEffects: () => draft.effects.filter((row) => !row.done).map((row) => row.pending),
    completeEffect: (id) => {
      effect(id).done = true;
    },
    countEffectFailure: (id) => {
      const row = effect(id);
      row.failures += 1;
      return row.failures;
    },
    streams: () => [...new Set(draft.events.map((event) => event.meta.stream))],
  };
}

/**
 * A store that keeps everything in memory, for tests of the application. It passes the same contract
 * suite as the store on disk, which is what makes it a fair substitute.
 */
export class MemoryStore implements WorkStore {
  private tables: Tables = { commands: new Map(), events: [], effects: [] };

  transaction<Value>(work: (tx: WorkTransaction) => Value): Value {
    const draft = copyOf(this.tables);
    const value = work(transactionOver(draft));
    this.tables = draft;
    return value;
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
