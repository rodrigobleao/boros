import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Log, logOf, type StoredEvent } from "@boros/application";
import { RecordedTroubles, stored, TOO_LONG } from "@boros/application/testing";
import {
  ABSENT,
  evolve,
  isOpen,
  type StreamEvent,
  type StreamId,
  StreamIdSchema,
  type StreamState,
} from "@boros/kernel";
import { lastState, plan, policy, type Turn, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { SqliteStore } from "../sqlite-store.ts";

const root = mkdtempSync(join(tmpdir(), "boros-read-in-parts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const lives = fc.array(fc.tuple(plan, policy, fc.array(fc.nat(), { minLength: 5, maxLength: 30 })), {
  minLength: 1,
  maxLength: 3,
});

const partOfLog = fc.record({
  life: fc.nat(),
  turns: fc.integer({ min: 0, max: 8 }),
  isByAnotherConnection: fc.boolean(),
  isAfterUndoneOne: fc.boolean(),
  isSpoiled: fc.integer({ min: 0, max: 15 }).map((drawn) => drawn === 15),
});
type PartOfLog = typeof partOfLog extends fc.Arbitrary<infer Part> ? Part : never;

type Life = { readonly stream: StreamId; readonly turns: readonly Turn[]; told: number; recorded: number };

const lifeNotToldYet = (index: number, turns: readonly Turn[]): Life => ({
  stream: StreamIdSchema.parse(`stream-${index}`),
  turns,
  told: 0,
  recorded: 0,
});

const reached = { ended: 0, undone: 0, spoiled: 0, followedAnother: 0, empty: 0, ofOneEvent: 0, open: 0 };

const RESUMED: StreamEvent = { type: "StreamResumed" };

function placeAfterRecorded({ stream, recorded }: Life, bodies: readonly StreamEvent[]): StoredEvent[] {
  return bodies.map((body, index) => {
    const sequence = recorded + index + 1;
    return { meta: stored(stream, sequence, sequence, RESUMED).meta, body };
  });
}

type LogAsTold = Log & { readonly trouble: readonly string[] | undefined };

function readAsToldToCaller(store: SqliteStore, stream: StreamId): Promise<LogAsTold> {
  const troubles = new RecordedTroubles();
  return store.transaction(async (tx) => {
    const log = await logOf(tx, stream, troubles);
    return { ...log, trouble: troubles.lastToldOf(`the log of the stream ${stream}`) };
  });
}

function foldFromFirstEvent({ history, trouble }: LogAsTold): StreamState {
  let state: StreamState = ABSENT;
  for (const { body } of history) state = evolve(state, body);
  if (trouble?.length === 0) return state;
  return { status: "inconsistent", event: undefined, previous: state.status };
}

async function appendAndReadInUndoneTransaction(store: SqliteStore, life: Life): Promise<void> {
  const cut = new Error("The process stopped before the end of the transaction.");
  const undone = store.transaction(async (tx) => {
    await tx.append(placeAfterRecorded(life, [RESUMED, RESUMED]));
    await logOf(tx, life.stream);
    throw cut;
  });
  await expect(undone).rejects.toThrow();
  reached.undone += 1;
}

async function recordNextPart(store: SqliteStore, life: Life, part: PartOfLog): Promise<void> {
  const until = life.told + part.turns;
  const said = life.turns.slice(life.told, until).flatMap((turn) => turn.events);
  const events = placeAfterRecorded(life, part.isSpoiled ? [...said, TOO_LONG] : said);
  const isStillOpen = isOpen(lastState(life.turns.slice(0, until)));
  await store.transaction(async (tx) => {
    await tx.append(events);
    await tx.setOpen(life.stream, isStillOpen);
  });
  if (life.recorded > 0 && events.length > 0) reached.followedAnother += 1;
  if (life.recorded > 0 && events.length === 0) reached.empty += 1;
  if (life.recorded > 0 && events.length === 1) reached.ofOneEvent += 1;
  if (events.length > 0) reached[isStillOpen ? "open" : "ended"] += 1;
  if (part.isSpoiled) reached.spoiled += 1;
  life.told = until;
  life.recorded += events.length;
}

async function expectToReadAsNewStore(store: SqliteStore, file: string, all: readonly Life[]): Promise<void> {
  const reader = new SqliteStore(file);
  for (const { stream, recorded } of all) {
    const atOnce = await readAsToldToCaller(reader, stream);
    expect(await readAsToldToCaller(store, stream)).toEqual(atOnce);
    expect(atOnce.state).toEqual(foldFromFirstEvent(atOnce));
    if (atOnce.trouble?.length === 0) expect(atOnce.history).toHaveLength(recorded);
  }
  reader.close();
}

describe("the store on disk, reading after each part of generated logs", () => {
  it("gives the same history and state as a new store that reads at once, whoever added the part and whatever was undone", async () => {
    let files = 0;
    const parts = fc.array(partOfLog, { minLength: 2, maxLength: 12 });
    await fc.assert(
      fc.asyncProperty(lives, parts, async (drawnLives, drawnParts) => {
        const file = join(root, `store-${++files}.db`);
        const store = new SqliteStore(file);
        const beside = new SqliteStore(file);
        const all = drawnLives.map(([steps, limits, picks], index) =>
          lifeNotToldYet(index, walk(steps, limits, picks, true)),
        );
        for (const part of drawnParts) {
          const life = all[part.life % all.length] ?? lifeNotToldYet(0, []);
          if (part.isAfterUndoneOne) await appendAndReadInUndoneTransaction(store, life);
          await recordNextPart(part.isByAnotherConnection ? beside : store, life, part);
          await expectToReadAsNewStore(store, file, all);
        }
        beside.close();
        store.close();
      }),
      { numRuns: 40 },
    );
    for (const times of Object.values(reached)) expect(times).toBeGreaterThan(0);
  });
});
