import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Application } from "@boros/application";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_STEP,
  CALLS_OF_STARTING_BOROS,
  callsIn,
  type Death,
  everyDeath,
  mortal,
} from "@boros/application/testing";
import { temporaryFolderOfJob } from "@boros/jobs";
import { leaveFolderOfEndedJob } from "@boros/jobs/testing";
import { PolicySchema } from "@boros/kernel";
import { fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overview, type Request, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { LOCK_FILE, RUNS_FOLDER } from "../constants.ts";
import { installTestProject, requestOf, type TestInstallation } from "../testing/installation.ts";
import {
  listTemporaryFoldersOfJobs,
  useTemporaryFolderInside,
} from "../testing/temporary-folders-of-runs.ts";

const STEPS_OF_BOOKS = 2;
const CALLS_IN_A_FULL_RUN =
  CALLS_OF_STARTING_BOROS + STEPS_OF_BOOKS * CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

const books = requestOf(
  "books",
  { title: "Add the book model", path: "model.txt", content: "a book\n" },
  { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n" },
);

let installed: TestInstallation;
let temporary = "";
beforeEach(async () => {
  installed = await installTestProject();
  temporary = useTemporaryFolderInside(installed.folder);
});
afterEach(() => {
  vi.unstubAllEnvs();
  installed.remove();
});

function leaveTemporaryFolderOfEndedRun(): void {
  const folderOfRun = join(installed.dataDir, RUNS_FOLDER, "books", "run-that-nobody-waits-for");
  leaveFolderOfEndedJob(folderOfRun, "a start", 0);
  mkdirSync(temporaryFolderOfJob(folderOfRun));
  expect(listTemporaryFoldersOfJobs(temporary)).not.toEqual([]);
}

/** Submits the requests and works as the only process of the data folder, until there is nothing left or the process dies. */
async function submitAndWork(app: Application, requests: readonly Request[]): Promise<void> {
  for (const request of requests) await submit(app, installed.project, request);
  await work(app, installed.dataDir);
}

/** Submits the requests and works until the process dies at the given call. */
async function workUntilDeath(death: Death, ...requests: Request[]): Promise<void> {
  const first = compose(installed);
  const doomed = mortal(first, death);
  await Promise.race([submitAndWork(doomed.app, requests).catch(() => {}), doomed.died]);
  // What the dead process had asked for ends first. Otherwise the rest of a rebase of its own would
  // go on step by step beside the next process, in the same workspace, as no kill leaves it.
  await doomed.atRest();
  await first.store.close();
  // The dead process never released its lock, and its process id is ours. The test removes the lock,
  // which is what the next process does when it finds the lock of a process that is gone.
  rmSync(join(installed.dataDir, LOCK_FILE), { force: true });
  leaveTemporaryFolderOfEndedRun();
}

/** How many calls to the outside world the work on the requests makes, when the process lives through it. */
async function callsToDeliver(...requests: Request[]): Promise<number> {
  const first = compose(installed);
  try {
    return await callsIn(first, (app) => submitAndWork(app, requests));
  } finally {
    await first.store.close();
  }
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
  it("dies at every call that the work makes: none is left out", async () =>
    expect(await callsToDeliver(books)).toBe(CALLS_IN_A_FULL_RUN));

  it.each(everyDeath(CALLS_IN_A_FULL_RUN))(
    "at call $atCall, $moment it took effect: a new process delivers the request once, and leaves no temporary folder of a run",
    async (death) => {
      await workUntilDeath(death, books);
      const lines = await surviveAndFinish();

      const { repository } = installed.project;
      expect(lines).toEqual([expect.stringContaining("merged")]);
      expect(listTemporaryFoldersOfJobs(temporary)).toEqual([]);
      expect(await subjectsOf(repository, "main")).toEqual([
        "Add the endpoint",
        "Add the book model",
        "Start the project",
      ]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");
    },
  );
});

/**
 * Two requests that pass their gate alone and fail it together. One of them enters the trunk. The
 * other is rebased on top of it, fails the gate there and must be parked, whenever the process dies:
 * under a policy of one attempt and no rescue, the ladder has no rung left to repair it with.
 */
const left = requestOf("left", { title: "Add the left half", path: "left.txt", content: "left\n" });
const right = requestOf("right", { title: "Add the right half", path: "right.txt", content: "right\n" });

/** The same installation under a policy of one attempt per step, and no rescue. */
function withOneAttempt(installation: TestInstallation): TestInstallation {
  const policy = PolicySchema.parse({ ...installation.settings.policy, maxAttemptsPerStep: 1 });
  return { ...installation, settings: { ...installation.settings, policy } };
}

const CALLS_OF_THE_FIRST_TO_ENTER = CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_UNTIL_THE_TRUNK_REBASES = CALLS_OF_A_STEP + 1;
const ROUNDS_THAT_REFUSE_THE_REBASED = 2;
const NOTICE_THAT_IT_IS_PARKED = 1;
const CALLS_OF_THE_REBASED =
  CALLS_UNTIL_THE_TRUNK_REBASES +
  ROUNDS_THAT_REFUSE_THE_REBASED * CALLS_OF_A_LOCAL_ROUND +
  NOTICE_THAT_IT_IS_PARKED;
const CALLS_WITH_A_REBASE = CALLS_OF_STARTING_BOROS + CALLS_OF_THE_FIRST_TO_ENTER + CALLS_OF_THE_REBASED;

describe("a request that breaks on top of the trunk, the process dying at any call", () => {
  beforeEach(() => {
    installed = withOneAttempt(installed);
  });

  it("dies at every call that the work makes: none is left out", async () =>
    expect(await callsToDeliver(left, right)).toBe(CALLS_WITH_A_REBASE));

  it.each(everyDeath(CALLS_WITH_A_REBASE))(
    "at call $atCall, $moment it took effect: the trunk never takes what did not pass the gate again, and no temporary folder of a run is left",
    async (death) => {
      await workUntilDeath(death, left, right);
      const lines = await surviveAndFinish();
      expect(listTemporaryFoldersOfJobs(temporary)).toEqual([]);

      // The two work at once from the same trunk, so either half may get there first. The other one
      // is rebased on top of it, fails the gate there, has no rung left, and must stay out.
      const { repository } = installed.project;
      const subjects = await subjectsOf(repository, "main");
      expect(subjects).toHaveLength(2);
      expect(["Add the left half", "Add the right half"]).toContain(subjects[0]);
      // Compared as a whole, so that a failure shows how each of the two ended.
      const endings = lines.map((line) => line.replace(/^\w+ {2}/, "").replace(/ {2}\(.*$/, "")).sort();
      expect(endings).toEqual([
        expect.stringMatching(/^merged at [0-9a-f]{10}$/),
        "parked: broken_after_rebase. The gate check refused the stream once it was put on top of the trunk. It reported: exit code 1",
      ]);
    },
  );
});
