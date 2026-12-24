import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isOpen } from "@boros/kernel";
import { lastState, plan, policy, walk } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { THE_OPEN_STREAMS } from "./open-streams.ts";
import { MIGRATIONS } from "./schema.ts";
import { SqliteStore } from "./sqlite-store.ts";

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

describe("the change of the tables that fills the open streams", () => {
  it("says of every stream what the rule of the kernel says of its events", async () => {
    let ended = 0;
    let stillOpen = 0;
    await fc.assert(
      fc.asyncProperty(lives, async (streams) => {
        const file = join(mkdtempSync(join(root, `database-${++databases}-`)), "boros.db");
        const old = new DatabaseSync(file);
        old.exec(MIGRATIONS.slice(0, BEFORE).join("\n"));
        const insert = old.prepare(
          "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
        );
        const expected: string[] = [];
        streams.forEach(([steps, limits, picks], index) => {
          const stream = `stream-${index}`;
          const turns = walk(steps, limits, picks, true);
          // A database from before this change holds no reading of the trunk: boros read it only later.
          turns
            .flatMap((turn) => turn.events)
            .filter((body) => !body.type.startsWith("Trunk"))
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
