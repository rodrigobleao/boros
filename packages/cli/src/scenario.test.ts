import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commitAt, fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

/** Submits the requests, works until idle and answers the overview. */
async function deliver(...requests: ReturnType<typeof requestOf>[]): Promise<string[]> {
  const app = compose(installed);
  try {
    for (const request of requests) submit(app, installed.project, request);
    await work(app, installed.dataDir);
    return overview(app);
  } finally {
    app.store.close();
  }
}

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

describe("a scripted request, with real git, a real database and a real gate", () => {
  it(
    "goes from the request to commits on the trunk, one per step",
    async () => {
      const lines = await deliver(books);
      const { repository } = installed.project;

      expect(await subjectsOf(repository, "main")).toEqual([
        "Add the endpoint",
        "Add the book model",
        "Start the project",
      ]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");
      expect(lines).toEqual([expect.stringMatching(/^books {2}merged at [0-9a-f]{10}$/)]);
    },
    TIMEOUT_MS,
  );

  it(
    "is parked when its gate keeps failing, with the trunk untouched and the evidence kept",
    async () => {
      const trunkBefore = await commitAt(installed.project.repository, "main");
      const broken = requestOf("broken", {
        title: "Write a broken file",
        path: "bad.txt",
        content: "BROKEN",
      });
      const lines = await deliver(broken);

      expect(lines).toEqual(["broken  parked: attempts_exhausted. The gate check failed."]);
      expect(await commitAt(installed.project.repository, "main")).toBe(trunkBefore);
      const evidence = readFileSync(join(installed.dataDir, "evidence", "broken", "check.log"), "utf8");
      expect(evidence.trimEnd().endsWith("failed")).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "does nothing when it is run again after it finished",
    async () => {
      await deliver(books);
      const trunk = await commitAt(installed.project.repository, "main");
      expect(await deliver()).toEqual([expect.stringContaining("merged")]);
      expect(await commitAt(installed.project.repository, "main")).toBe(trunk);
    },
    TIMEOUT_MS,
  );
});

describe("two requests at once", () => {
  it(
    "both enter the trunk when they touch different files, the second on top of the first",
    async () => {
      const pricing = requestOf("pricing", { title: "Add a discount", path: "discount.txt", content: "5\n" });
      const lines = await deliver(books, pricing);
      const { repository } = installed.project;

      expect(lines.every((line) => line.includes("merged"))).toBe(true);
      expect((await subjectsOf(repository, "main")).sort()).toEqual(
        ["Add a discount", "Add the book model", "Add the endpoint", "Start the project"].sort(),
      );
      expect(await fileAt(repository, "main", "discount.txt")).toBe("5");
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
    },
    TIMEOUT_MS,
  );

  it(
    "the first enters and the second is parked when they change the same lines",
    async () => {
      const raise = requestOf("raise", { title: "Raise the price", path: "prices.txt", content: "12\n" });
      const lower = requestOf("lower", { title: "Lower the price", path: "prices.txt", content: "8\n" });
      const lines = await deliver(raise, lower);

      expect(lines[0]).toContain("merged");
      expect(lines[1]).toContain("parked: conflict");
      expect(await fileAt(installed.project.repository, "main", "prices.txt")).toBe("12");
      expect(existsSync(join(installed.dataDir, "workspaces", "lower"))).toBe(true);
    },
    TIMEOUT_MS,
  );
});
