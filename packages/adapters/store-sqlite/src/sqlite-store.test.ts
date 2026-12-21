import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describeWorkStore } from "@boros/application/testing";
import {
  CommandIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { SqliteStore } from "./sqlite-store.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-store-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
const newFile = () => join(folder, `store-${++files}.db`);

describeWorkStore("the store on disk", () => new SqliteStore(newFile()));

describe("the store on disk", () => {
  it("still has what was recorded after it is closed and opened again", () => {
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
    first.transaction((tx) => tx.recordCommand(meta, stream, "accepted"));
    first.close();

    const second = new SqliteStore(file);
    expect(second.transaction((tx) => tx.hasCommand(meta.id))).toBe(true);
    second.close();
  });

  it("refuses a database written by a newer version", () => {
    const file = newFile();
    const database = new DatabaseSync(file);
    database.exec("pragma user_version = 99");
    database.close();
    expect(() => new SqliteStore(file)).toThrow("newer than this program");
  });
});
