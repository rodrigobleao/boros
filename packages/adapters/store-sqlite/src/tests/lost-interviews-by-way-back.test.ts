import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lostFrom, writeUpdatedStoreWithWork } from "../testing/lost-work.ts";
import { inDatabase } from "../testing/store-of-update.ts";

const root = mkdtempSync(join(tmpdir(), "boros-lost-interviews-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("what a way back would lose of the interviews", () => {
  it("names each entry of an interview kept since by its kind and its project, and nothing that it holds", async () => {
    const typed = "the words the owner typed";
    const entry = (kind: string, name: string, origin = "'acme', 'shop'") =>
      `insert into interviews (organization, project, kind, name, interview, body) values (${origin}, '${kind}', '${name}', 'orders', '{"commandAsTyped":"${typed}"}');`;
    const file = join(mkdtempSync(join(root, "data-")), "boros.db");
    await writeUpdatedStoreWithWork(file, {
      before: entry("run", "interview-orders-1") + entry("answer", "orders"),
    });
    inDatabase(file, (store) => {
      store.exec(
        [
          entry("run", "interview-orders-2"),
          entry("acceptance", "orders"),
          entry("answer", "orders", "'acme', 'site'"),
          entry("answer", "orders", "'other', 'shop'"),
          entry("shelf", "orders"),
        ].join("\n"),
      );
    });
    const lost = lostFrom(file);
    expect(lost).toEqual([
      'what the run "interview-orders-2" of the interview "orders" of the project "acme/shop" consumed',
      'the acceptance of the answer of the interview "orders" of the project "acme/shop"',
      'the answer of the interview "orders" of the project "acme/site", with the command as it was typed',
      'the answer of the interview "orders" of the project "other/shop", with the command as it was typed',
      'an entry that this boros cannot read of the interview "orders" of the project "acme/shop"',
    ]);
    expect(lost.join("\n")).not.toContain(typed);
  });
});
