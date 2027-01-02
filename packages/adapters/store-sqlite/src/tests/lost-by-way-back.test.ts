import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InstantSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { ANSWER_FOR_EACH_TABLE } from "../answers-for-tables.ts";
import { putCopyInPlace } from "../index.ts";
import { MIGRATIONS } from "../schema.ts";
import {
  ANA,
  BOROS,
  command,
  effectDone,
  event,
  lostFrom,
  record,
  writeUpdatedStoreWithWork,
} from "../testing/lost-work.ts";
import {
  copyOf,
  DURING_TRIAL,
  inDatabase,
  killProcessAfterWriting,
  LEFT,
  MOVE,
  REFUSAL,
  TAKEN,
} from "../testing/store-of-update.ts";

const root = mkdtempSync(join(tmpdir(), "boros-lost-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function updatedStore(changes?: readonly string[]): Promise<string> {
  const file = join(mkdtempSync(join(root, "data-")), "boros.db");
  await writeUpdatedStoreWithWork(file, changes === undefined ? {} : { changes });
  return file;
}

async function lostAfter(statements: string): Promise<string[]> {
  const file = await updatedStore();
  inDatabase(file, (store) => store.exec(statements));
  return lostFrom(file);
}

describe("the tables of the store", () => {
  it("each have an answer to whether their rows count, and those that do not say why", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(MIGRATIONS.join("\n"));
    const tables = database
      .prepare("select name from sqlite_schema where type = 'table' and name <> 'sqlite_sequence'")
      .all()
      .map((row) => row["name"]);
    database.close();
    expect([...ANSWER_FOR_EACH_TABLE.keys()].sort()).toEqual(tables.sort());
    const notCounted = [...ANSWER_FOR_EACH_TABLE].filter(([, answer]) => !answer.counts);
    expect(notCounted).toEqual([
      ["streams", { counts: false, why: "which streams are open is worked out from the events" }],
      [
        "open_troubles",
        { counts: false, why: "the open troubles are only about the version that is given up" },
      ],
      [
        "facts_of_places",
        {
          counts: false,
          why: "the facts of the places are readings of the machine, which it soon gives again",
        },
      ],
      [
        "entry_batches",
        {
          counts: false,
          why: "a batch of streams that is not known is only gathered again, from the first of the line",
        },
      ],
      [
        "progress_of_notifications",
        { counts: false, why: "how far the notifications went only says where to go on from" },
      ],
    ]);
  });
});

describe("what a way back would lose", () => {
  it("is nothing for a version that only started, and told its troubles, its places, which streams are open and which enter together", async () => {
    const lost = await lostAfter(`
      ${record("started", null, { kind: "started", version: "0.6.0", at: 3 })}
      insert into open_troubles (about, place, kind, words, since) values ('the disk', 0, 'k', 'short', 1);
      update streams set open = 0;
      insert into facts_of_places (fact, body) values ('open_places', '{}');
      insert into entry_batches (organization, project, body) values ('acme', 'shop', '{}');
      insert into progress_of_notifications (organization, project, last_digest_until) values ('acme', 'shop', 5);
      update effects set failures = 1, retry_at = 9 where id = 'waits';
      insert into effects (id, stream, origin, body) values ('waits-too', 'kept', '{}', '{"kind":"RunGates"}');
    `);
    expect(lost).toEqual([]);
  });

  it("is not the refusal of this very update, which is written in the copy", async () => {
    expect(await lostAfter(record("updateRefused", TAKEN, REFUSAL))).toEqual([]);
  });

  it("names each request and each order by its stream, and counts the ones of boros itself", async () => {
    const lost = await lostAfter(
      [
        command("1", "one", "OpenStream", ANA),
        command("2", "two", "PlanStream", '{"kind":"service","id":"ci"}'),
        command("3", "kept", "CancelStream", ANA, "rejected"),
        command("4", "kept", "ResumeStream", ANA),
        command("5", "kept", "AuthorizeStream", ANA),
        command("6", "kept", "PaintStream", ANA),
        command("7", "kept", "ResumeStream", "no actor"),
        command("8", "kept", "ReportRun", BOROS),
        command("9", "one", "StartWork", BOROS),
        command("10", "kept", "ReportGates", BOROS),
      ].join("\n"),
    );
    expect(lost).toEqual([
      'the request of the stream "one"',
      'the request of the stream "two"',
      'the order to cancel the stream "kept", which was not taken',
      'the order to resume the stream "kept"',
      'the order to authorize the stream "kept"',
      'the order PaintStream to the stream "kept"',
      'the order to resume the stream "kept"',
      '2 orders of boros itself to the stream "kept"',
      '1 order of boros itself to the stream "one"',
    ]);
  });

  it("counts the events of each stream that the copy does not hold", async () => {
    expect(await lostAfter([event("kept", 2), event("new", 1), event("kept", 3)].join("\n"))).toEqual([
      '2 events of the stream "kept"',
      '1 event of the stream "new"',
    ]);
  });

  it("names each effect that was carried out since, also one that the copy holds as waiting", async () => {
    const words = {
      PlanWork: "the planning",
      ExecuteRun: "a run of an agent",
      DiagnoseStep: "the diagnosis of a step",
      ReplanWork: "a new planning of what is left",
      AnalyzeSpending: "the analysis of what was spent",
      AnalyzeLadderEnd: "the analysis of a step that used up its tries",
      RunGates: "a round of gates",
      AwaitChecks: "a round of checks at the remote",
      SealStep: "the commit of a step",
      AssessChange: "a look at what changed",
      ReviewChange: "a review",
      Integrate: "the entry into the trunk",
      Announce: "the notice of how it ended",
      ReadTrunk: "a reading of the trunk",
    };
    const kinds = Object.keys(words);
    const lost = await lostAfter(
      [
        "update effects set done = 1 where id = 'waits';",
        ...kinds.map((kind) => effectDone(kind, JSON.stringify({ kind }))),
        effectDone("unknown", '{"kind":"Vanish"}'),
        effectDone("empty", ""),
      ].join("\n"),
    );
    const unread = "something that this boros cannot read";
    expect(lost).toEqual(
      ["a round of gates", ...Object.values(words), unread, unread].map(
        (what) => `${what}, carried out for the stream "kept"`,
      ),
    );
  });

  it("names the refusals of other updates, the later moves and the records that cannot be read", async () => {
    const lost = await lostAfter(
      [
        record("updateRefused", LEFT, { ...REFUSAL, tried: LEFT }),
        record("runtimeMoved", null, { ...MOVE, at: InstantSchema.parse(40) }),
        record("vanished", null, {}),
        record("vanished", null, { kind: "started", version: "0.6.0", at: 3 }),
      ].join("\n"),
    );
    expect(lost).toEqual([
      `the refusal of the update to commit ${LEFT}`,
      `the move of boros from commit ${LEFT} to commit ${TAKEN}`,
      "a record of the installation that this boros cannot read",
      "a record of the installation that this boros cannot read",
    ]);
  });

  it("names the looks, the stops of a queue and the checks that are new or say something else", async () => {
    const lost = await lostAfter(`
      insert into looks (organization, project, run, body) values ('acme', 'shop', 'look-2', '{}');
      update queue_stops set body = '{"ended":1}';
      insert into queue_stops (organization, project, id, body) values ('acme', 'site', 'stop-1', '{}');
      update checks_on_trunks set body = '{"kind":"red"}';
      insert into checks_on_trunks (organization, project, trunk, gate, body) values ('acme', 'shop', 'abd', 'ci', '{}');
    `);
    expect(lost).toEqual([
      'the look "look-2" at the project "acme/shop"',
      'what is known of a stop of the queue of the project "acme/shop"',
      'what is known of a stop of the queue of the project "acme/site"',
      'what the check "ci" said of commit abc of the project "acme/shop"',
      'what the check "ci" said of commit abd of the project "acme/shop"',
    ]);
  });

  it.each(["owner_told_at", "last_notice_not_taken_at"])(
    "names an order to hold back whose %s was written since",
    async (column) => {
      expect(await lostAfter(`update orders_to_hold_back set ${column} = 5`)).toEqual([
        'the order to drain the project "acme/shop"',
      ]);
    },
  );

  it("names the orders to hold back that were given or lifted since", async () => {
    const lost = await lostAfter(`
      update orders_to_hold_back set lifted_at = 5;
      insert into orders_to_hold_back (id, organization, project, since, body) values
        ('order-2', '', '', 6, '{"kind":"pause"}'), ('order-3', 'acme', 'site', 7, '{}');
    `);
    expect(lost).toEqual([
      'the order to drain the project "acme/shop", and that it was lifted',
      "the order to pause the installation",
      'an order that this boros cannot read, of the project "acme/site"',
    ]);
  });

  it("counts the notifications of each project that were recorded, read or settled since, and names nothing that they hold", async () => {
    const insert = (id: string, project: string) =>
      `insert into notifications (id, organization, project, kind, key, body) values ('${id}', 'acme', '${project}', 'parked', '${id}', '{"title":"Sell books"}');`;
    expect(await lostAfter(insert("2", "shop") + insert("3", "site") + insert("4", "shop"))).toEqual([
      '2 notifications of the project "acme/shop", or that they were read or settled',
      '1 notification of the project "acme/site", or that it was read or settled',
    ]);
    const changed = ['1 notification of the project "acme/shop", or that it was read or settled'];
    expect(await lostAfter("update notifications set read_at = 5")).toEqual(changed);
    expect(await lostAfter("update notifications set settled_at = 5")).toEqual(changed);
    expect(await lostAfter("delete from notifications")).toEqual([]);
  });

  it("holds the last writes of a killed process, and reading it changes no store at rest and keeps none open", async () => {
    const file = await updatedStore();
    const read = () =>
      readdirSync(dirname(file)).map((name) => [name, readFileSync(join(dirname(file), name), "base64")]);
    const before = read();
    expect(lostFrom(file)).toEqual([]);
    expect(read()).toEqual(before);
    killProcessAfterWriting(file, DURING_TRIAL);
    expect(lostFrom(file)).toEqual([`1 event of the stream "${DURING_TRIAL}"`]);
    expect(putCopyInPlace(file, REFUSAL)).toEqual({ kind: "inPlace" });
  });
});

describe("what a way back would lose, told by a boros older than the database", () => {
  it("names the rows of a table that it does not know, and nothing of one with no row", async () => {
    const odd = 'odd "table"';
    const file = await updatedStore([
      'create table shelves (name text not null) strict; create table "odd ""table""" (name text) strict;',
    ]);
    expect(lostFrom(file)).toEqual([]);
    inDatabase(file, (store) => {
      store.exec(`insert into shelves values ('a'), ('b'); insert into "odd ""table""" values ('c')`);
    });
    expect(lostFrom(file)).toEqual([
      `1 row of the table "${odd}", which this boros does not know`,
      '2 rows of the table "shelves", which this boros does not know',
    ]);
  });

  it("names what a column that it does not know holds, once it is not what every row got", async () => {
    const file = await updatedStore([
      "alter table looks add column shelf text; alter table looks add column weight integer not null default 7;",
    ]);
    expect(lostFrom(file)).toEqual([]);
    inDatabase(file, (store) => store.exec("update looks set shelf = 'a', weight = 8"));
    expect(lostFrom(file)).toEqual([
      'what 1 row of the table "looks" holds in "shelf", which this boros does not know',
      'what 1 row of the table "looks" holds in "weight", which this boros does not know',
    ]);
    inDatabase(file, (store) => {
      store.exec("update looks set weight = 7");
      store.exec(
        "insert into looks (organization, project, run, body, shelf) values ('a', 'b', 'c', '{}', 'd')",
      );
    });
    expect(lostFrom(file)).toEqual([
      'the look "c" at the project "a/b"',
      'what 2 rows of the table "looks" hold in "shelf", which this boros does not know',
    ]);
  });

  it("names a table that it cannot read, or that is gone, and goes on with the others", async () => {
    const file = await updatedStore([
      "alter table events rename column stream to name_of_stream; drop table looks; drop table open_troubles;",
    ]);
    inDatabase(file, (store) => store.exec(command("1", "one", "OpenStream", ANA)));
    expect(lostFrom(file)).toEqual([
      'the request of the stream "one"',
      'whatever the table "events" holds, which this boros cannot read: no such column: held.stream',
      'whatever the table "looks" holds, which this boros cannot read: no such table: main.looks',
    ]);
  });
});

describe("what a way back to a much earlier version would lose", () => {
  it("counts every row of a table, and every value of a column, that the copy has no place for", async () => {
    const file = await updatedStore();
    inDatabase(copyOf(file), (copy) => {
      copy.exec("drop table looks; alter table orders_to_hold_back drop column last_notice_not_taken_at;");
    });
    expect(lostFrom(file)).toEqual(['the look "look-1" at the project "acme/shop"']);
    inDatabase(file, (store) => store.exec("update orders_to_hold_back set last_notice_not_taken_at = 5"));
    expect(lostFrom(file)).toEqual([
      'the look "look-1" at the project "acme/shop"',
      'the order to drain the project "acme/shop"',
    ]);
  });
});
