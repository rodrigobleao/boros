import {
  type CommandId,
  type EffectId,
  EffectSchema,
  type Instant,
  type KeptTrouble,
  type StreamId,
} from "@boros/kernel";
import { CursorSchema, type PlacedEvent } from "../cursor.ts";
import { UnreadableLog, whyNoEvent } from "../log.ts";
import { type Look, LookSchema } from "../look.ts";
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
  /** The looks at the projects, in the order they were recorded. */
  looks: Look[];
  troubles: KeptTrouble[];
};

function copyOf(tables: Tables): Tables {
  return {
    commands: new Map(tables.commands),
    events: [...tables.events],
    effects: tables.effects.map((row) => ({ ...row })),
    open: new Map(tables.open),
    looks: [...tables.looks],
    troubles: [...tables.troubles],
  };
}

function streamsIn(events: readonly StoredEvent[], origin?: Origin): StreamId[] {
  const first = new Map<StreamId, StoredEvent>();
  for (const event of events) if (!first.has(event.meta.stream)) first.set(event.meta.stream, event);
  const belongs = ({ meta }: StoredEvent) =>
    !origin || (meta.organization === origin.organization && meta.project === origin.project);
  return [...first.values()].filter(belongs).map((event) => event.meta.stream);
}

/**
 * Why each event that was asked about cannot be read again, or nothing when it can. The store on
 * disk parses every row that it reads. This one holds values, so it asks the same schema once of
 * each event, and answers as the store on disk would have.
 */
const asked = new WeakMap<StoredEvent, string | undefined>();

function whyUnreadable(event: StoredEvent): string | undefined {
  if (!asked.has(event)) asked.set(event, whyNoEvent(event.body));
  return asked.get(event);
}

/** Whether each effect that was asked about is read again, asked once of each as above. */
const readable = new WeakMap<PendingEffect, boolean>();

function isReadable(pending: PendingEffect): boolean {
  const known = readable.get(pending) ?? EffectSchema.safeParse(pending.effect).success;
  readable.set(pending, known);
  return known;
}

/**
 * A look as the store on disk reads it again: what its schema parsed, which holds nothing that the
 * schema does not name, or none when the schema refuses it.
 */
function readLook(look: Look): Look[] {
  const parsed = LookSchema.safeParse(look);
  return parsed.success ? [parsed.data] : [];
}

/** Whether a look is of one project. */
function isOf(look: Look, { organization, project }: Origin): boolean {
  return look.organization === organization && look.project === project;
}

/** The events of a stream, or the failure of a store that reads an event it cannot read, with the ones before it. */
function eventsIn(events: readonly StoredEvent[], stream: StreamId): StoredEvent[] {
  const own = events.filter((event) => event.meta.stream === stream);
  const first = own.findIndex((event) => whyUnreadable(event) !== undefined);
  const why = own[first] && whyUnreadable(own[first]);
  if (why === undefined) return own;
  throw new UnreadableLog(stream, own.slice(0, first), why);
}

/**
 * Which of two texts comes first by their code points, as the store on disk orders them. `<` compares
 * the halves that an emoji is written in, and puts it before characters that it comes after.
 */
function textOrder(one: string, other: string): number {
  const [ours, theirs] = [[...one], [...other]];
  const at = ours.findIndex((character, index) => character !== theirs[index]);
  // No character differs: the texts are the same, or the first is how the other begins.
  if (at === -1) return ours.length - theirs.length;
  return (ours[at]?.codePointAt(0) ?? -1) - (theirs[at]?.codePointAt(0) ?? -1);
}

/** The one told first first, and between two told first together, what they are about and then their words. */
function troubleOrder(one: KeptTrouble, other: KeptTrouble): number {
  return (
    one.firstTold - other.firstTold || textOrder(one.about, other.about) || textOrder(one.words, other.words)
  );
}

/** The troubles of `about` in place of those it had, refused when one is about anything else. */
function keptIn(
  kept: readonly KeptTrouble[],
  about: string,
  troubles: readonly KeptTrouble[],
): KeptTrouble[] {
  const stray = troubles.find((trouble) => trouble.about !== about);
  if (stray) throw new Error(`A trouble about ${stray.about} is not one about ${about}.`);
  const unique = new Map(troubles.map((trouble) => [trouble.words, trouble]));
  return [...kept.filter((trouble) => trouble.about !== about), ...unique.values()];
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
    eventsOf: (stream) => eventsIn(draft.events, stream),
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
        .filter((row) => !row.done && isReadable(row.pending))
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
        .slice(0, limit)
        .filter(({ event }) => whyUnreadable(event) === undefined),
    lastCursor: () => CursorSchema.parse(draft.events.length),
    recordLook: (look) => {
      if (!draft.looks.some((known) => isOf(known, look) && known.run === look.run)) draft.looks.push(look);
    },
    looksOf: (origin) => draft.looks.filter((look) => isOf(look, origin)).flatMap(readLook),
    troubles: () => [...draft.troubles].sort(troubleOrder),
    keepTroubles: (about, troubles) => {
      draft.troubles = keptIn(draft.troubles, about, troubles);
    },
    forgetTroubles: (before) => {
      draft.troubles = draft.troubles.filter((trouble) => trouble.lastTold >= before);
    },
  };
}

/**
 * A store that keeps everything in memory, for tests of the application. It passes the same contract
 * suite as the store on disk, which is what makes it a fair substitute.
 */
export class MemoryStore implements WorkStore {
  private tables: Tables = {
    commands: new Map(),
    events: [],
    effects: [],
    open: new Map(),
    looks: [],
    troubles: [],
  };
  /** The tables from before the last transaction that recorded a command, for a test to lose it. */
  private beforeLastCommand = this.tables;
  private readonly turns = new Turns();

  transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return this.turns.take(async () => {
      const draft = copyOf(this.tables);
      const value = await work(transactionOver(draft));
      if (draft.commands.size > this.tables.commands.size) this.beforeLastCommand = this.tables;
      this.tables = draft;
      return value;
    });
  }

  /**
   * Loses the last commit, as a store on disk may when the machine stops: the last transaction that
   * recorded a command, and whatever was written after it. A transaction that only read is no
   * commit. A test asks for it; a store that is never asked keeps everything.
   */
  loseLastCommit(): void {
    this.tables = this.beforeLastCommand;
  }

  close(): void {}

  /** Every event of every stream, for assertions. */
  allEvents(): readonly StoredEvent[] {
    return this.tables.events;
  }

  eventsOf(stream: StreamId): StoredEvent[] {
    return eventsIn(this.tables.events, stream);
  }
}
