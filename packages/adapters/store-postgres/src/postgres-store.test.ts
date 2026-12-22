import { describeWorkStore } from "@boros/application/testing";
import {
  CommandIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { PostgresStore } from "./postgres-store.ts";
import { CLUSTER_STOP_TIMEOUT_MS, startCluster } from "./testing/cluster.ts";

/** These tests need a PostgreSQL on the machine. Where there is none, there is nothing to prove here. */
const cluster = await startCluster();
afterAll(() => cluster?.stop(), CLUSTER_STOP_TIMEOUT_MS);

const fresh = async () => {
  if (!cluster) throw new Error("PostgreSQL is not installed.");
  return cluster.database();
};

describe.skipIf(!cluster)("with a real PostgreSQL", () => {
  describeWorkStore("the store in PostgreSQL", async () => new PostgresStore(await fresh()));

  const meta = {
    id: CommandIdSchema.parse("command-1"),
    organization: OrganizationIdSchema.parse("acme"),
    project: ProjectIdSchema.parse("shop"),
    actor: { kind: "system" as const },
    issuedAt: InstantSchema.parse(1_766_000_000_000),
  };
  const stream = StreamIdSchema.parse("stream-1");

  it("still has what was recorded after it is closed and opened again", async () => {
    const database = await fresh();
    const first = new PostgresStore(database);
    await first.transaction((tx) =>
      tx.recordCommand({ meta, stream, type: "StartWork", disposition: "accepted" }),
    );
    await first.close();

    const second = new PostgresStore(database);
    expect(await second.transaction((tx) => tx.hasCommand(meta.id))).toBe(true);
    const [kept] = await second.transaction((tx) => tx.commandsAfter(meta.organization, 0, 10));
    expect(kept?.value).toEqual({ meta, stream, type: "StartWork", disposition: "accepted" });
    await second.close();
  });

  it("refuses a database written by a newer version", async () => {
    const database = await fresh();
    const older = new PostgresStore(database);
    await older.transaction(() => undefined);
    await older.close();
    const admin = new pg.Client(database);
    await admin.connect();
    await admin.query("update boros_schema set version = 99");
    await admin.end();

    const store = new PostgresStore(database);
    await expect(store.transaction(() => undefined)).rejects.toThrow("newer than this program");
    await store.close();
  });

  it("says so when the database cannot be reached, at the first thing that is asked of it", async () => {
    const store = new PostgresStore({ host: "127.0.0.1", port: 1, user: "boros", database: "missing" });
    await expect(store.transaction(() => undefined)).rejects.toThrow();
  });

  it("gives transactions their turn: one that waits in the middle is not overtaken by the next", async () => {
    const store = new PostgresStore(await fresh());
    const order: string[] = [];
    const slow = store.transaction(async (tx) => {
      order.push("first begins");
      await tx.streams();
      await new Promise((resolve) => setTimeout(resolve, 50));
      order.push("first ends");
    });
    const quick = store.transaction(() => {
      order.push("second");
    });
    await Promise.all([slow, quick]);
    expect(order).toEqual(["first begins", "first ends", "second"]);
    await store.close();
  });
});
