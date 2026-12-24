import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WorkStore } from "@boros/application";
import { describeWorkStore } from "@boros/application/testing";
import {
  CommandIdSchema,
  EffectIdSchema,
  InstantSchema,
  KeptTroubleSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import { SqliteStore } from "./sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-store-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The version of the tables before a failed effect kept the instant of its next try. */
const BEFORE_THE_WAIT = 5;

let files = 0;
const newFile = () => join(folder, `store-${++files}.db`);

/** The file of each store that the suite opened, to open the same one as a process that starts again would. */
const fileOf = new WeakMap<WorkStore, string>();

function openIn(file: string): SqliteStore {
  const store = new SqliteStore(file);
  fileOf.set(store, file);
  return store;
}

describeWorkStore(
  "the store on disk",
  () => openIn(newFile()),
  async (store) => {
    await store.close();
    return openIn(fileOf.get(store) ?? newFile());
  },
);

describe("the store on disk", () => {
  it("still has what was recorded after it is closed and opened again", async () => {
    const file = newFile();
    const stream = StreamIdSchema.parse("stream-1");
    const meta = {
      id: CommandIdSchema.parse("command-1"),
      organization: OrganizationIdSchema.parse("acme"),
      project: ProjectIdSchema.parse("shop"),
      actor: { kind: "system" as const },
      issuedAt: InstantSchema.parse(1),
    };
    const first = new SqliteStore(file);
    await first.transaction((tx) =>
      tx.recordCommand({ meta, stream, type: "StartWork", disposition: "accepted" }),
    );
    first.close();

    const second = new SqliteStore(file);
    expect(await second.transaction((tx) => tx.hasCommand(meta.id))).toBe(true);
    second.close();
  });

  it("brings a database of the fifth version up to date: its effects stay, with no instant of a next try", async () => {
    const file = newFile();
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS.slice(0, BEFORE_THE_WAIT).join("\n"));
    const insert = old.prepare(
      "insert into effects (id, stream, origin, body, failures) values (?, ?, ?, ?, ?)",
    );
    const origin = JSON.stringify({ organization: "acme", project: "shop" });
    const waiting = { kind: "RunGates", ask: 1, purpose: "step" };
    insert.run("effect-1", "stream-1", origin, JSON.stringify(waiting), 2);
    old.exec(`pragma user_version = ${BEFORE_THE_WAIT}`);
    old.close();

    const store = new SqliteStore(file);
    const effect = EffectIdSchema.parse("effect-1");
    await store.transaction(async (tx) => {
      const [pending] = await tx.pendingEffects();
      expect(pending).toMatchObject({ id: "effect-1", effect: waiting });
      expect(pending).not.toHaveProperty("retryAt");
      expect(await tx.countEffectFailure(effect)).toBe(3);
      await tx.postponeEffect(effect, InstantSchema.parse(60_000));
    });
    store.close();

    const reopened = new DatabaseSync(file);
    expect(reopened.prepare("pragma user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(reopened.prepare("select retry_at from effects").all()).toEqual([{ retry_at: 60_000 }]);
    reopened.close();
    expect(existsSync(`${file}.before-version-${SCHEMA_VERSION}`)).toBe(true);
  });

  it("still has the instant of the next try of an effect after it is closed and opened again", async () => {
    const file = newFile();
    const pending = {
      id: EffectIdSchema.parse("effect-1"),
      stream: StreamIdSchema.parse("stream-1"),
      origin: { organization: OrganizationIdSchema.parse("acme"), project: ProjectIdSchema.parse("shop") },
      effect: { kind: "RunGates", ask: 1, purpose: "step" } as const,
    };
    const retryAt = InstantSchema.parse(60_000);
    const first = new SqliteStore(file);
    await first.transaction(async (tx) => {
      await tx.enqueue([pending]);
      await tx.postponeEffect(pending.id, retryAt);
    });
    first.close();

    const second = new SqliteStore(file);
    expect(await second.transaction((tx) => tx.pendingEffects())).toEqual([{ ...pending, retryAt }]);
    second.close();
  });

  it("writes a copy of itself that is a whole database, while it stays open", async () => {
    const file = newFile();
    const copy = newFile();
    const store = new SqliteStore(file);
    const stream = StreamIdSchema.parse("stream-1");
    const meta = {
      id: CommandIdSchema.parse("command-1"),
      organization: OrganizationIdSchema.parse("acme"),
      project: ProjectIdSchema.parse("shop"),
      actor: { kind: "system" as const },
      issuedAt: InstantSchema.parse(1),
    };
    await store.transaction((tx) =>
      tx.recordCommand({ meta, stream, type: "StartWork", disposition: "accepted" }),
    );
    await store.backupTo(copy);
    await store.transaction((tx) =>
      tx.recordCommand({
        meta: { ...meta, id: CommandIdSchema.parse("command-2") },
        stream,
        type: "StartWork",
        disposition: "accepted",
      }),
    );
    store.close();

    const restored = new SqliteStore(copy);
    expect(await restored.transaction((tx) => tx.hasCommand(meta.id))).toBe(true);
    expect(await restored.transaction((tx) => tx.hasCommand(CommandIdSchema.parse("command-2")))).toBe(false);
    restored.close();
    await expect(new SqliteStore(file).backupTo(copy)).rejects.toThrow();
  });

  it("leaves the troubles out of its copy, and keeps them itself", async () => {
    const file = newFile();
    const copy = newFile();
    const store = new SqliteStore(file);
    const words = "The secret ghp_kept-only-on-this-machine was refused.";
    const told = { about: "the quota of claude", words, firstTold: 1, lastTold: 2 };
    const trouble = KeptTroubleSchema.parse(told);
    await store.transaction((tx) => tx.keepTroubles(trouble.about, [trouble]));
    await store.backupTo(copy);
    // A second one, from the same store, is made the same way.
    const again = newFile();
    await store.backupTo(again);

    expect(await store.transaction((tx) => tx.troubles())).toEqual([trouble]);
    store.close();
    for (const made of [copy, again]) {
      // Nothing of a trouble is in the file, not even on a page that no row uses any more.
      expect(readFileSync(made).includes(words)).toBe(false);
      expect(readFileSync(made).includes(trouble.about)).toBe(false);
      expect(readdirSync(dirname(made)).filter((name) => name.startsWith(basename(made)))).toEqual([
        basename(made),
      ]);
      const restored = new SqliteStore(made);
      expect(await restored.transaction((tx) => tx.troubles())).toEqual([]);
      restored.close();
    }
  });

  it("refuses a database written by a newer version", async () => {
    const file = newFile();
    const database = new DatabaseSync(file);
    database.exec("pragma user_version = 99");
    database.close();
    expect(() => new SqliteStore(file)).toThrow("newer than this program");
  });
});
