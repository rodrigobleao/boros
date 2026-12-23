import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Application } from "@boros/application";
import { type Death, mortal } from "@boros/application/testing";
import { fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, type Request, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { LOCK_FILE } from "./constants.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

const TIMEOUT_MS = 30_000;

/** Every call to the outside world in a run of two steps: three per step, and the merge. */
const CALLS_IN_A_FULL_RUN = 7;
const everyDeath: Death[] = Array.from({ length: CALLS_IN_A_FULL_RUN }, (_, index) => index + 1).flatMap(
  (atCall) => [
    { atCall, moment: "before" as const },
    { atCall, moment: "after" as const },
  ],
);

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

/** The same application, with the calls to the outside world going through ports that will die. */
function doomedBy(app: Application, death: Death): { app: Application; died: Promise<void> } {
  const real = {
    resume: app.runtime.resume.bind(app.runtime),
    describe: app.codeMap.describe.bind(app.codeMap),
    start: app.runtime.start.bind(app.runtime),
    run: app.gates.run.bind(app.gates),
    prepare: app.workspaces.prepare.bind(app.workspaces),
    reopen: app.workspaces.reopen.bind(app.workspaces),
    replant: app.workspaces.replant.bind(app.workspaces),
    locate: app.workspaces.locate.bind(app.workspaces),
    marksLeft: app.workspaces.marksLeft.bind(app.workspaces),
    candidate: app.workspaces.candidate.bind(app.workspaces),
    export: app.workspaces.export.bind(app.workspaces),
    offer: app.workspaces.offer.bind(app.workspaces),
    seal: app.workspaces.seal.bind(app.workspaces),
    changes: app.workspaces.changes.bind(app.workspaces),
    integrate: app.workspaces.integrate.bind(app.workspaces),
  };
  const { ports, died } = mortal(real, death);
  return { app: { ...app, runtime: ports, workspaces: ports, gates: ports, codeMap: ports }, died };
}

/** Submits the requests and works until the process dies at the given call. */
async function workUntilDeath(death: Death, ...requests: Request[]): Promise<void> {
  const first = compose(installed);
  const doomed = doomedBy(first, death);
  for (const request of requests) await submit(doomed.app, installed.project, request);
  await Promise.race([work(doomed.app, installed.dataDir).catch(() => {}), doomed.died]);
  await first.store.close();
  // The dead process never released its lock, and its process id is ours. The test removes the lock,
  // which is what the next process does when it finds the lock of a process that is gone.
  rmSync(join(installed.dataDir, LOCK_FILE), { force: true });
}

/** A new process over the same data folder works until idle. Answers the overview. */
async function surviveAndFinish(): Promise<string[]> {
  const survivor = compose(installed);
  try {
    await work(survivor, installed.dataDir);
    return await overview(survivor);
  } finally {
    await survivor.store.close();
  }
}

describe("with real git and a real database, the process dying at any call to the outside world", () => {
  it.each(everyDeath)(
    "at call $atCall, $moment it took effect: a new process delivers the request once",
    async (death) => {
      await workUntilDeath(death, books);
      const lines = await surviveAndFinish();

      const { repository } = installed.project;
      expect(lines).toEqual([expect.stringContaining("merged")]);
      expect(await subjectsOf(repository, "main")).toEqual([
        "Add the endpoint",
        "Add the book model",
        "Start the project",
      ]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");
    },
    TIMEOUT_MS,
  );
});

/**
 * Two requests that pass their gate alone and fail it together. One of them enters the trunk. The
 * other is rebased on top of it, fails the gate there and must be parked, whenever the process dies.
 */
const left = requestOf("left", { title: "Add the left half", path: "left.txt", content: "left\n" });
const right = requestOf("right", { title: "Add the right half", path: "right.txt", content: "right\n" });

/**
 * Four calls for the request that gets there first, and six for the other: its run, gates, commit,
 * rebase, the gates again, and the gates once more because they refused it.
 */
const CALLS_WITH_A_REBASE = 10;
const everyDeathWithARebase: Death[] = Array.from(
  { length: CALLS_WITH_A_REBASE },
  (_, index) => index + 1,
).flatMap((atCall) => [
  { atCall, moment: "before" as const },
  { atCall, moment: "after" as const },
]);

describe("a request that breaks on top of the trunk, the process dying at any call", () => {
  it.each(everyDeathWithARebase)(
    "at call $atCall, $moment it took effect: the trunk never takes what did not pass the gate again",
    async (death) => {
      await workUntilDeath(death, left, right);
      const lines = await surviveAndFinish();

      // The two work at once from the same trunk, so either half may get there first. The other one
      // is rebased on top of it, fails the gate there, and must stay out.
      const { repository } = installed.project;
      const subjects = await subjectsOf(repository, "main");
      expect(subjects).toHaveLength(2);
      expect(["Add the left half", "Add the right half"]).toContain(subjects[0]);
      // Compared as a whole, so that a failure shows how each of the two ended.
      const endings = lines.map((line) => line.replace(/^\w+ {2}/, "").replace(/ {2}\(.*$/, "")).sort();
      expect(endings).toEqual([
        expect.stringMatching(/^merged at [0-9a-f]{10}$/),
        "parked: broken_after_rebase. The gate check failed.",
      ]);
    },
    TIMEOUT_MS,
  );
});
