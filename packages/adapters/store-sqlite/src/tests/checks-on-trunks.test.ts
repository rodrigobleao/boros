import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CheckOnTrunkSchema } from "@boros/application";
import { afterAll, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION, THE_CHECKS_ON_TRUNKS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-checks-on-trunks-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const passed = CheckOnTrunkSchema.parse({
  kind: "passed",
  organization: "acme",
  project: "shop",
  trunk: "a".repeat(40),
  gate: "verify",
  timesAsked: 1,
  waiting: [],
  returned: [],
});
const checksIn = (store: SqliteStore) => store.transaction((tx) => tx.checksOnTrunkOf(passed));

it("opens a database written before the checks on trunks were kept, and keeps them from there", async () => {
  const versionBefore = MIGRATIONS.indexOf(THE_CHECKS_ON_TRUNKS);
  expect(versionBefore).toBeGreaterThan(0);
  const file = join(folder, "older.db");
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS.slice(0, versionBefore).join("\n"));
  old.exec(`pragma user_version = ${versionBefore}`);
  old.close();

  const store = new SqliteStore(file);
  expect(await checksIn(store)).toEqual([]);
  await store.transaction((tx) => tx.keepCheckOnTrunk(passed));
  expect(await checksIn(store)).toEqual([passed]);
  store.close();
  const reopened = new DatabaseSync(file);
  expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
  reopened.close();
});

it("leaves out a row that is no JSON, and gives the ones after it", async () => {
  const file = join(folder, "spoiled.db");
  new SqliteStore(file).close();
  const db = new DatabaseSync(file);
  db.prepare(
    "insert into checks_on_trunks (organization, project, trunk, gate, body) values (?, ?, ?, ?, ?)",
  ).run("acme", "shop", "b".repeat(40), "verify", "{ not json");
  db.close();
  const store = new SqliteStore(file);
  await store.transaction((tx) => tx.keepCheckOnTrunk(passed));
  expect(await checksIn(store)).toEqual([passed]);
  store.close();
});
