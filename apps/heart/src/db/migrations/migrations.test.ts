import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Db } from "../database";
import { MIGRATIONS } from "../migrations";

const files = readdirSync(import.meta.dirname)
  .filter((f) => /^\d{4}-.+\.ts$/.test(f))
  .sort();

describe("migrations", () => {
  it("are numbered 1, 2, 3… in the order they are applied", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1));
  });

  it("list every migration file, each under its own version", () => {
    expect(files.map((f) => Number(f.slice(0, 4)))).toEqual(MIGRATIONS.map((m) => m.version));
  });

  it("bring a new database to the last version", () => {
    const db = new Db(":memory:");
    expect(db.version()).toBe(MIGRATIONS.at(-1)?.version);
    db.close();
  });
});
