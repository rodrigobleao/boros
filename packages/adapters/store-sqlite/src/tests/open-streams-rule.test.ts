import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isOpen, type ParkReason } from "@boros/kernel";
import { lastState, plan, policy, type Turn, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { THE_OPEN_STREAMS } from "../open-streams.ts";
import { MIGRATIONS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const root = mkdtempSync(join(tmpdir(), "boros-open-rule-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BEFORE = MIGRATIONS.indexOf(THE_OPEN_STREAMS);

/**
 * Streams as boros may have left them in a database: each one driven by commands that make sense
 * for it and by some that do not, so some are under way, some stopped for each kind of reason,
 * some were taken up again and some are in the trunk.
 */
const lives = fc.array(fc.tuple(plan, policy, fc.array(fc.nat(), { maxLength: 30 })), {
  minLength: 1,
  maxLength: 25,
});

let databases = 0;

const REASONS_NEWER_THAN_THE_CHANGE: ReadonlySet<ParkReason> = new Set([
  "runs_without_turn",
  "could_not_run",
  "vendor_refused_request",
  "after_ended",
]);

function couldBeThereBeforeTheChange(turns: readonly Turn[]): boolean {
  const state = lastState(turns);
  if (state.status === "divided") return false;
  return state.status !== "parked" || !REASONS_NEWER_THAN_THE_CHANGE.has(state.reason);
}

const KINDS_BESIDE_WORK: ReadonlySet<string> = new Set([
  "ProcessesEnded",
  "WorkStartLost",
  "ChecksSent",
  "ChecksToldStuck",
  "StuckChecksWentOn",
]);

const isKindFromBeforeTheChange = ({ type }: { type: string }) =>
  !type.startsWith("Trunk") && !type.startsWith("Urgency") && !KINDS_BESIDE_WORK.has(type);

describe("the change of the tables that fills the open streams", () => {
  it("says of every stream what the rule of the kernel says of its events", async () => {
    let ended = 0;
    let stillOpen = 0;
    await fc.assert(
      fc.asyncProperty(lives, async (drawn) => {
        const streams = drawn
          .map(([steps, limits, picks]) => walk(steps, limits, picks, true))
          .filter(couldBeThereBeforeTheChange);
        const file = join(mkdtempSync(join(root, `database-${++databases}-`)), "boros.db");
        const old = new DatabaseSync(file);
        old.exec(MIGRATIONS.slice(0, BEFORE).join("\n"));
        const insert = old.prepare(
          "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
        );
        const expected: string[] = [];
        streams.forEach((turns, index) => {
          const stream = `stream-${index}`;
          turns
            .flatMap((turn) => turn.events)
            .filter(isKindFromBeforeTheChange)
            .forEach((body, at) => {
              insert.run(stream, at + 1, "acme", "shop", "{}", JSON.stringify(body));
            });
          if (isOpen(lastState(turns))) expected.push(stream);
        });
        old.exec(`pragma user_version = ${BEFORE}`);
        old.close();

        const store = new SqliteStore(file);
        const open = await store.transaction((tx) => tx.openStreams());
        store.close();
        rmSync(dirname(file), { recursive: true, force: true });

        expect(open).toEqual(expected);
        stillOpen += expected.length;
        ended += streams.length - expected.length;
      }),
      { numRuns: 60 },
    );
    // The lives above reach both kinds, or the property would hold for nothing.
    expect(stillOpen).toBeGreaterThan(0);
    expect(ended).toBeGreaterThan(0);
  });
});
