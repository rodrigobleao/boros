import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLUSTER_STOP_TIMEOUT_MS, startCluster } from "@boros/store-postgres/testing";
import { fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "./testing/installation.ts";

/** These tests run real git, real commands and a real PostgreSQL. Each one may take a few seconds. */
const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");

/** Where there is no PostgreSQL for this machine, there is nothing to prove here. */
const cluster = await startCluster();
afterAll(() => cluster?.stop(), CLUSTER_STOP_TIMEOUT_MS);

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

describe.skipIf(!cluster)("a scripted request, with real git and the work kept in PostgreSQL", () => {
  it(
    "goes from the request to commits on the trunk, and a second boros finds it all there",
    async () => {
      const database = await cluster?.database();
      if (!database) throw new Error("PostgreSQL did not start.");
      const first = compose({ ...installed, database });
      try {
        await submit(first, installed.project, books);
        await work(first, installed.dataDir);
        expect(await overview(first)).toEqual([
          expect.stringMatching(/^books {2}merged at [0-9a-f]{10} {2}\(2 sessions, /),
        ]);
      } finally {
        await first.store.close();
      }
      const { repository } = installed.project;
      expect(await subjectsOf(repository, "main")).toEqual([
        "Add the endpoint",
        "Add the book model",
        "Start the project",
      ]);
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");

      // Nothing of the work is in the data folder: another boros, with the same database, knows it all.
      const second = compose({ ...installed, database });
      try {
        expect(await overview(second)).toEqual([expect.stringContaining("books  merged at ")]);
        await work(second, installed.dataDir);
        expect(await second.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
      } finally {
        await second.store.close();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "is reached through the command line when the variable names the database",
    async () => {
      const database = await cluster?.database();
      if (!database) throw new Error("PostgreSQL did not start.");
      const { user, password, host, port, database: name } = database;
      const address = `postgres://${user}:${password}@${host}:${port}/${name}`;
      writeFileSync(
        join(installed.folder, "project.json"),
        JSON.stringify({ ...installed.project, repository: "project.git" }),
      );
      writeFileSync(join(installed.folder, "request.json"), JSON.stringify(books));
      writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
      const boros = (...args: string[]) =>
        spawnSync(
          process.execPath,
          [
            "--disable-warning=ExperimentalWarning",
            BOROS,
            ...args,
            "--project",
            "project.json",
            "--data",
            "data",
            "--policy",
            "policy.yaml",
          ],
          { cwd: installed.folder, encoding: "utf8", env: { ...process.env, BOROS_DATABASE_URL: address } },
        );

      expect(boros("submit", "request.json").stdout).toBe("books  accepted\n");
      expect(boros("run").stdout).toMatch(/^books {2}merged at /);
      expect(boros("status").stdout).toMatch(/^books {2}merged at /);
    },
    TIMEOUT_MS,
  );
});
