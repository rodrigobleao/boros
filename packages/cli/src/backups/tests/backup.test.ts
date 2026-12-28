import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InstantSchema } from "@boros/kernel";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "../../commands/commands.ts";
import { compose } from "../../commands/compose.ts";
import { installTestProject, requestOf, type TestInstallation } from "../../testing/installation.ts";
import { backup, rehearse, restore } from "../backup.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 60_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });
const broken = requestOf("broken", { title: "Write a broken file", path: "bad.txt", content: "BROKEN" });
const trunks = { shop: "main" };

/** Delivers one request and leaves another parked, then answers the overview. */
async function workDone(): Promise<string[]> {
  const app = compose(installed);
  try {
    await submit(app, installed.project, books);
    await submit(app, installed.project, broken);
    await work(app, installed.dataDir);
    return await overview(app);
  } finally {
    await app.store.close();
  }
}

const copyAt = () => join(installed.folder, "backup");

/** The time that the clock of the application gives when a backup is made. */
const MADE_AT = InstantSchema.parse(Date.UTC(2026, 11, 23, 9));

describe("a backup", () => {
  it(
    "holds the database and the repository, and says what is in it",
    async () => {
      await workDone();
      const manifest = await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);

      expect(manifest).toMatchObject({
        madeAt: "2026-12-23T09:00:00.000Z",
        streams: 2,
        repositories: [{ project: "shop", file: "shop.bundle" }],
      });
      expect(manifest.events).toBeGreaterThan(10);
      expect(existsSync(join(copyAt(), "boros.db"))).toBe(true);
      expect(JSON.parse(readFileSync(join(copyAt(), "backup.json"), "utf8"))).toEqual(manifest);
    },
    TIMEOUT_MS,
  );

  it(
    "passes its rehearsal: it is restored aside, read by this program, and its merged work is in the trunk",
    async () => {
      await workDone();
      await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
      expect(await rehearse(copyAt(), trunks)).toMatchObject({ streams: 2, merged: 1, problems: [] });
    },
    TIMEOUT_MS,
  );

  it(
    "is refused where a backup already is, and where there is nothing to back up",
    async () => {
      await workDone();
      await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
      await expect(backup(installed.dataDir, [installed.project], copyAt(), MADE_AT)).rejects.toThrow(
        "is not empty",
      );
      const empty = join(installed.folder, "no-data");
      await expect(
        backup(empty, [installed.project], join(installed.folder, "other"), MADE_AT),
      ).rejects.toThrow("no database");
    },
    TIMEOUT_MS,
  );
});

describe("the rehearsal of a backup", () => {
  it(
    "finds a file that was damaged after the backup",
    async () => {
      await workDone();
      await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
      appendFileSync(join(copyAt(), "shop.bundle"), "noise");

      const { problems } = await rehearse(copyAt(), trunks);
      expect(problems).toEqual(["The file shop.bundle is missing or is not the one that was backed up."]);
    },
    TIMEOUT_MS,
  );

  it(
    "finds a repository that does not hold the work that the database says was merged",
    async () => {
      await workDone();
      const manifest = await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
      // The backup of a repository from before the work, passed off as the one of this backup.
      const stale = join(installed.folder, "stale");
      const { repository } = installed.project;
      const { execFileSync } = await import("node:child_process");
      execFileSync("git", ["clone", "--quiet", "--bare", repository, stale]);
      execFileSync("git", ["update-ref", "refs/heads/main", "refs/heads/main~1"], { cwd: stale });
      execFileSync("git", ["bundle", "create", "--quiet", join(copyAt(), "shop.bundle"), "main"], {
        cwd: stale,
      });
      const { createHash } = await import("node:crypto");
      const sha256 = createHash("sha256")
        .update(readFileSync(join(copyAt(), "shop.bundle")))
        .digest("hex");
      const forged = { ...manifest, repositories: [{ project: "shop", file: "shop.bundle", sha256 }] };
      writeFileSync(join(copyAt(), "backup.json"), JSON.stringify(forged));

      const { problems, merged } = await rehearse(copyAt(), trunks);
      expect(merged).toBe(0);
      expect(problems).toEqual([
        expect.stringMatching(/^The stream books is merged at [0-9a-f]{40}, which is not in the trunk/),
      ]);
    },
    TIMEOUT_MS,
  );
});

/**
 * Writes after the last event of a stream one that this program cannot read, past boros, the way
 * an earlier program could: a park whose detail is longer than an event holds.
 */
function spoil(database: string, stream: string): void {
  const body = JSON.stringify({ type: "StreamParked", reason: "effect_failed", detail: "x".repeat(501) });
  const db = new DatabaseSync(database);
  db.prepare(
    `insert into events (stream, sequence, organization, project, meta, body)
     select stream, sequence + 1, organization, project,
       json_set(meta, '$.sequence', sequence + 1, '$.id', 'event-past-boros'), ?
     from events where stream = ? order by sequence desc limit 1`,
  ).run(body, stream);
  db.close();
}

describe("a backup of a database that holds an event this program cannot read", () => {
  it(
    "is made all the same, and its rehearsal names the stream: its work is no longer known to be in the trunk",
    async () => {
      await workDone();
      const whole = await backup(
        installed.dataDir,
        [installed.project],
        join(installed.folder, "whole"),
        MADE_AT,
      );
      spoil(join(installed.dataDir, "boros.db"), "books");

      const manifest = await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);

      // The events that were read are counted: all but the one that cannot be.
      expect(manifest).toMatchObject({ streams: 2, events: whole.events });
      expect(await rehearse(copyAt(), trunks)).toMatchObject({
        streams: 2,
        merged: 0,
        problems: ["The events of the stream books cannot be replayed."],
      });
    },
    TIMEOUT_MS,
  );
});

describe("a restore", () => {
  it(
    "brings back the work and the repository after both were lost, and boros goes on from there",
    async () => {
      const before = await workDone();
      const { repository } = installed.project;
      const trunkBefore = await commitAt(repository, "main");
      await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);

      rmSync(installed.dataDir, { recursive: true, force: true });
      rmSync(repository, { recursive: true, force: true });
      const rehearsal = await restore(copyAt(), installed.dataDir, [installed.project]);
      expect(rehearsal.problems).toEqual([]);

      expect(await commitAt(repository, "main")).toBe(trunkBefore);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      const app = compose(installed);
      try {
        expect(await overview(app)).toEqual(before);
        const more = requestOf("more", {
          title: "Add the endpoint",
          path: "endpoint.txt",
          content: "GET /books\n",
        });
        await submit(app, installed.project, more);
        await work(app, installed.dataDir);
        expect((await overview(app)).at(-1)).toMatch(/^more {2}merged at /);
        expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");
      } finally {
        await app.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "overwrites nothing: not a database that is there, nor a repository",
    async () => {
      await workDone();
      await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
      await expect(restore(copyAt(), installed.dataDir, [installed.project])).rejects.toThrow(
        "already a database",
      );
      rmSync(installed.dataDir, { recursive: true, force: true });
      await expect(restore(copyAt(), installed.dataDir, [installed.project])).rejects.toThrow(
        "already something at",
      );
    },
    TIMEOUT_MS,
  );

  it(
    "is not made from a backup that does not pass its rehearsal",
    async () => {
      await workDone();
      await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
      appendFileSync(join(copyAt(), "boros.db"), "noise");
      rmSync(installed.dataDir, { recursive: true, force: true });
      rmSync(installed.project.repository, { recursive: true, force: true });

      const { problems } = await restore(copyAt(), installed.dataDir, [installed.project]);
      expect(problems).toHaveLength(1);
      expect(existsSync(join(installed.dataDir, "boros.db"))).toBe(false);
      expect(existsSync(installed.project.repository)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "puts back a backup of the database alone, as boros takes each day, and keeps the repository that is there",
    async () => {
      const app = compose(installed);
      let before: string[];
      try {
        await submit(app, installed.project, books);
        before = await overview(app);
      } finally {
        await app.store.close();
      }
      const { repository } = installed.project;
      const trunkBefore = await commitAt(repository, "main");
      const daily = join(installed.dataDir, "backups", "daily");
      await backup(installed.dataDir, [], daily, MADE_AT);

      rmSync(join(installed.dataDir, "boros.db"));
      const rehearsal = await restore(daily, installed.dataDir, [installed.project]);

      expect(rehearsal.problems).toEqual([]);
      expect(await commitAt(repository, "main")).toBe(trunkBefore);
      const restored = compose(installed);
      try {
        expect(await overview(restored)).toEqual(before);
      } finally {
        await restored.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a backup of the database alone where the repository is gone too, and says to put it back first",
    async () => {
      await compose(installed).store.close();
      const daily = join(installed.dataDir, "backups", "daily");
      await backup(installed.dataDir, [], daily, MADE_AT);
      rmSync(join(installed.dataDir, "boros.db"));
      rmSync(installed.project.repository, { recursive: true, force: true });

      await expect(restore(daily, installed.dataDir, [installed.project])).rejects.toThrow(
        `The backup holds no repository for the project shop, and there is none at ${installed.project.repository}: put it back first, from the remote of the project.`,
      );
      expect(existsSync(join(installed.dataDir, "boros.db"))).toBe(false);
    },
    TIMEOUT_MS,
  );
});
