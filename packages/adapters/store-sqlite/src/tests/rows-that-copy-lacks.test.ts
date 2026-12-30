import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lostFrom, record, writeUpdatedStoreWithWork } from "../testing/lost-work.ts";
import { copyOf, inDatabase } from "../testing/store-of-update.ts";

const root = mkdtempSync(join(tmpdir(), "boros-rows-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function lostAfter(statements: string, before = ""): Promise<string[]> {
  const file = join(mkdtempSync(join(root, "data-")), "boros.db");
  await writeUpdatedStoreWithWork(file, { before });
  inDatabase(file, (store) => store.exec(statements));
  return lostFrom(file);
}

describe("a row that differs from one of the copy in one part of its name alone", () => {
  it("is a look that the copy lacks", async () => {
    const lost = await lostAfter(`
      insert into looks (organization, project, run, body) values
        ('bolt', 'shop', 'look-1', '{}'), ('acme', 'site', 'look-1', '{}');
    `);
    expect(lost).toEqual([
      'the look "look-1" at the project "bolt/shop"',
      'the look "look-1" at the project "acme/site"',
    ]);
  });

  it("is a record of the installation that the copy lacks", async () => {
    const lost = await lostAfter(
      record("vanished", "two", {}) + record("faded", "one", {}),
      record("vanished", "one", {}),
    );
    const unread = "a record of the installation that this boros cannot read";
    expect(lost).toEqual([unread, unread]);
  });

  it("is a stop of a queue that the copy lacks", async () => {
    const lost = await lostAfter(`
      insert into queue_stops (organization, project, id, body) values
        ('bolt', 'shop', 'stop-1', '{}'), ('acme', 'site', 'stop-1', '{}'), ('acme', 'shop', 'stop-2', '{}');
    `);
    expect(lost).toEqual([
      'what is known of a stop of the queue of the project "bolt/shop"',
      'what is known of a stop of the queue of the project "acme/site"',
      'what is known of a stop of the queue of the project "acme/shop"',
    ]);
  });

  it("is a check on a trunk that the copy lacks", async () => {
    const lost = await lostAfter(`
      insert into checks_on_trunks (organization, project, trunk, gate, body) values
        ('bolt', 'shop', 'abc', 'ci', '{}'), ('acme', 'site', 'abc', 'ci', '{}'),
        ('acme', 'shop', 'abd', 'ci', '{}'), ('acme', 'shop', 'abc', 'lint', '{}');
    `);
    expect(lost).toEqual([
      'what the check "ci" said of commit abc of the project "bolt/shop"',
      'what the check "ci" said of commit abc of the project "acme/site"',
      'what the check "ci" said of commit abd of the project "acme/shop"',
      'what the check "lint" said of commit abc of the project "acme/shop"',
    ]);
  });

  it("is an order to hold back that the copy lacks", async () => {
    const lost = await lostAfter(`
      insert into orders_to_hold_back (id, organization, project, since, body)
        values ('order-2', 'acme', 'site', 1, '{"kind":"drain","streams":[]}');
    `);
    expect(lost).toEqual(['the order to drain the project "acme/site"']);
  });
});

describe("a row of a table that the copy holds otherwise, or that nobody can read", () => {
  it("is an order to hold back that says something else since", async () => {
    expect(await lostAfter(`update orders_to_hold_back set body = '{"kind":"pause"}'`)).toEqual([
      'the order to pause the project "acme/shop"',
    ]);
  });

  it("is a command with no kind, which makes its table one that cannot be read", async () => {
    const lost = await lostAfter(`
      insert into commands (id, stream, organization, project, actor, disposition, issued_at)
        values ('later', 'kept', 'acme', 'shop', '{"kind":"system"}', 'accepted', 2);
    `);
    const start = 'whatever the table "commands" holds, which this boros cannot read: ';
    expect(lost).toEqual([expect.any(String)]);
    expect(lost[0]?.startsWith(start)).toBe(true);
  });

  it("is nothing for a table that neither the database nor the copy has", async () => {
    const file = join(mkdtempSync(join(root, "data-")), "boros.db");
    await writeUpdatedStoreWithWork(file);
    for (const path of [file, copyOf(file)]) inDatabase(path, (store) => store.exec("drop table looks"));
    expect(lostFrom(file)).toEqual([]);
  });
});
