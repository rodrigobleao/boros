import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ProjectConfig } from "@boros/application";
import { MARKS_VARIABLE, ownStart, startOf } from "@boros/jobs";
import { gitOutput } from "@boros/workspace-git";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { acquireInstanceLock } from "../../installation/instance-lock.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { readEverythingButKnownPlaces, readEverythingIn } from "../../testing/everything-in.ts";
import {
  installTestProject,
  requestOf,
  startInstallation,
  type TestInstallation,
} from "../../testing/installation.ts";
import {
  NEVER_TOLD,
  nodeCommand,
  OPEN,
  PASSED,
  projectOfInstallationWith,
  READS_THE_REPOSITORY,
  rehearseInInstallation,
} from "../../testing/trunk-rehearsals.ts";
import { overview, submit, work } from "../commands.ts";
import { compose } from "../compose.ts";

vi.setConfig({ testTimeout: 120_000 });

const ESCAPE = "\u001b";

let installed: TestInstallation;
let notes: string;
beforeEach(async () => {
  installed = await installTestProject();
  notes = join(installed.folder, "notes.txt");
});
afterEach(() => {
  vi.restoreAllMocks();
  installed.remove();
});

function shopWith(more: object): ProjectConfig {
  return projectOfInstallationWith(installed, more);
}

function rehearse(projects: readonly ProjectConfig[], isolation?: object, told?: Promise<unknown>) {
  return rehearseInInstallation(installed, projects, isolation, told);
}

async function readRepositoryAndDataFolder() {
  const { repository } = installed.project;
  const names = await gitOutput(repository, ["for-each-ref", "--format=%(refname) %(objectname)"]);
  const worktrees = await gitOutput(repository, ["worktree", "list", "--porcelain"]);
  return { names, worktrees, dataFolder: readEverythingButKnownPlaces(installed.dataDir) ?? {} };
}

const sharedLockOf = ({ repository }: ProjectConfig) => join(repository, "packed-refs.lock");

describe("a rehearsal of a project whose gate reads the repository through git", () => {
  it("passes when the gates run open", async () => {
    expect(await rehearse([shopWith(READS_THE_REPOSITORY)])).toStrictEqual([PASSED]);
  });
});

const CommandSeenSchema = z.object({
  name: z.string(),
  cwd: z.string(),
  environment: z.record(z.string(), z.string()),
});

function takeCommandsNoted() {
  const lines = readFileSync(notes, "utf8").trimEnd().split("\n");
  rmSync(notes);
  const noted = lines.map((line) => {
    const { cwd } = CommandSeenSchema.parse(JSON.parse(line));
    const written = line.replaceAll(basename(cwd), "name-of-the-stream");
    const { environment, ...command } = CommandSeenSchema.parse(JSON.parse(written));
    const { [MARKS_VARIABLE]: marks, ...others } = environment;
    return { marks, command: { ...command, environment: others } };
  });
  return { commands: noted.map(({ command }) => command), marks: noted.map(({ marks }) => marks) };
}

describe("the commands of a rehearsal", () => {
  it("run in the order, the place and the environment of the last round of gates of a stream, but for the mark that each one has of its own job", async () => {
    const note = `require("node:fs").appendFileSync(process.env.NOTES, JSON.stringify({
      name: process.argv[1], cwd: process.cwd(), environment: process.env }) + "\\n")`;
    const project = shopWith({
      setup: [nodeCommand("install", note)],
      gates: [nodeCommand("lint", note), nodeCommand("tests", note)],
      environment: { NOTES: notes, STORE_DIR: "/caches/store" },
    });
    expect(await rehearse([project])).toStrictEqual([PASSED]);
    const ofRehearsal = takeCommandsNoted();
    expect(ofRehearsal.commands.map(({ name }) => name)).toEqual(["install", "lint", "tests"]);
    for (const { environment } of ofRehearsal.commands) {
      expect(environment).toMatchObject({ STORE_DIR: "/caches/store", BOROS_PATCH: expect.any(String) });
    }

    const app = compose({ ...installed, project });
    try {
      const step = { title: "Add the model", path: "model.txt", content: "a book\n" };
      await submit(app, project, requestOf("sells-books-by-mail", step));
      await work(app, installed.dataDir);
      expect(await overview(app)).toEqual([expect.stringMatching(/^sells-books-by-mail {2}merged at /)]);
    } finally {
      await app.store.close();
    }
    const ofStream = takeCommandsNoted();
    expect(ofStream.commands.slice(-ofRehearsal.commands.length)).toEqual(ofRehearsal.commands);
    const marks = [...ofRehearsal.marks, ...ofStream.marks];
    expect(marks).not.toContain(undefined);
    expect(new Set(marks).size).toBe(marks.length);
  });
});

const ENDINGS = [
  { ending: "a pass", whatFollows: "", told: PASSED },
  {
    ending: "a failure",
    whatFollows: `console.log("${ESCAPE}[31mFAIL${ESCAPE}[39m a.test.ts\\n1 failed"); process.exit(3)`,
    told: {
      status: "wrong",
      seen: 'The gate "ends" ran on the trunk and failed: it ended with exit code 3.',
      said: "The first lines that it printed:\nFAIL a.test.ts\n1 failed",
    },
  },
  {
    ending: "an order to stop",
    whatFollows: "setTimeout(() => {}, 600_000)",
    told: {
      status: "warn",
      seen: "The rehearsal was told to stop before its commands ended. That says nothing of the installation.",
    },
  },
];

const NoteSchema = z.object({ pid: z.number(), foundLock: z.boolean() });

describe.each(ENDINGS)("a rehearsal that ends by $ending", ({ ending, whatFollows, told }) => {
  async function rehearseWithSharedLock() {
    const lock = sharedLockOf(installed.project);
    const noteAndFreeLock = `const fs = require("node:fs"); const { NOTES, SHARED_LOCK } = process.env;
      const foundLock = fs.existsSync(SHARED_LOCK); fs.rmSync(SHARED_LOCK, { force: true });
      fs.writeFileSync(NOTES, JSON.stringify({ pid: process.pid, foundLock })); ${whatFollows}`;
    const environment = { NOTES: notes, SHARED_LOCK: lock };
    const project = shopWith({ gates: [nodeCommand("ends", noteAndFreeLock)], environment });
    const before = await readRepositoryAndDataFolder();
    writeFileSync(lock, "");

    const toStop = ending === "an order to stop" ? waitOnTheClockUntil(() => existsSync(notes)) : NEVER_TOLD;
    expect(await rehearse([project], OPEN, toStop)).toEqual([expect.objectContaining(told)]);
    expect(await readRepositoryAndDataFolder()).toEqual(before);
    const { pid, foundLock } = NoteSchema.parse(JSON.parse(readFileSync(notes, "utf8")));
    await waitOnTheClockUntil(async () => (await startOf(pid)) === undefined);
    return { foundLock };
  }

  it("leaves all as it was where no boros works but for the record of the places, and removes at its start a shared lock that was left there", async () => {
    expect(await rehearseWithSharedLock()).toEqual({ foundLock: false });
    expect(readdirSync(installed.dataDir)).toEqual(["known-places"]);
  });

  it("leaves all as it was beside a boros that works, whose shared lock stays until its git ends", async () => {
    startInstallation(installed);
    mkdirSync(join(installed.dataDir, "workspaces"));
    const boros = await acquireInstanceLock(installed.dataDir);
    try {
      expect(await rehearseWithSharedLock()).toEqual({ foundLock: true });
    } finally {
      boros.release();
    }
  });
});

describe("a rehearsal of two projects that is told to stop during the first", () => {
  it("ends that one, and writes nothing in the repository of the other, whose shared lock stays", async () => {
    const files = { "README.md": "A blog.\n" };
    const repository = await createRepository(join(installed.folder, "blog"), files);
    writeFileSync(sharedLockOf({ ...installed.project, repository }), "");
    const lasts = `require("node:fs").writeFileSync(process.env.NOTES, "it runs"); setTimeout(() => {}, 600_000)`;
    const more = { gates: [nodeCommand("lasts", lasts)], environment: { NOTES: notes } };
    const before = readEverythingIn(repository);

    const toStop = waitOnTheClockUntil(() => existsSync(notes));
    const projects = [shopWith(more), shopWith({ ...more, id: "blog", repository })];
    expect(await rehearse(projects, OPEN, toStop)).toEqual([
      expect.objectContaining({
        project: "shop",
        seen: "The rehearsal was told to stop before its commands ended. That says nothing of the installation.",
      }),
      expect.objectContaining({
        project: "blog",
        seen: "The rehearsal was told to stop before it came to this project, so nothing of the project was rehearsed.",
      }),
    ]);
    expect(readEverythingIn(repository)).toEqual(before);
    expect(readdirSync(installed.dataDir)).toEqual(["known-places"]);
  });
});

describe("a rehearsal beside a boros that works", () => {
  it("leaves a shared lock that never goes, says that its branch could not go, and the next one takes it away", async () => {
    startInstallation(installed);
    const boros = await acquireInstanceLock(installed.dataDir);
    const project = shopWith(READS_THE_REPOSITORY);
    const before = await readRepositoryAndDataFolder();
    writeFileSync(sharedLockOf(project), "");
    const leftBehind = `${PASSED.seen} What the rehearsal made could not all be taken away.`;

    expect(await rehearse([project])).toEqual([
      expect.objectContaining({ status: "warn", seen: leftBehind }),
    ]);
    expect(existsSync(sharedLockOf(project))).toBe(true);

    rmSync(sharedLockOf(project));
    expect(await rehearse([project])).toStrictEqual([PASSED]);
    expect(await readRepositoryAndDataFolder()).toEqual(before);
    boros.release();
  });

  it("leaves the lock of a boros that started while the project before was rehearsed", async () => {
    const files = { "README.md": "A blog.\n" };
    const repository = await createRepository(join(installed.folder, "blog"), files);
    const lockOfBoros = join(installed.dataDir, "run.lock");
    const holder = JSON.stringify({ pid: process.pid, startedAt: ownStart() });
    const lock = sharedLockOf({ ...installed.project, repository });
    const environment = { RUN_LOCK: lockOfBoros, HOLDER: holder, SHARED_LOCK: lock };
    const start = `const fs = require("node:fs"); const { RUN_LOCK, HOLDER, SHARED_LOCK } = process.env;
      fs.writeFileSync(RUN_LOCK, HOLDER); fs.writeFileSync(SHARED_LOCK, "")`;
    const shop = shopWith({ gates: [nodeCommand("starts", start)], environment });
    const freeLock = 'require("node:fs").rmSync(process.env.SHARED_LOCK)';
    const gates = [nodeCommand("frees", freeLock)];
    const blog = shopWith({ id: "blog", repository, gates, environment });

    expect(await rehearse([shop, blog])).toStrictEqual([PASSED, { ...PASSED, project: "blog" }]);
    expect(readEverythingButKnownPlaces(installed.dataDir)).toEqual({ "run.lock": holder });
  });
});

describe("what a rehearsal does not take away or keep to itself", () => {
  it("is a file that a gate wrote in a folder that the rehearsal made", async () => {
    const kept = join(installed.dataDir, "evidence", "kept.txt");
    const write = 'require("node:fs").writeFileSync(process.env.KEPT, "of the gate")';
    const project = shopWith({ gates: [nodeCommand("writes", write)], environment: { KEPT: kept } });
    expect(await rehearse([project])).toStrictEqual([PASSED]);
    expect(readFileSync(kept, "utf8")).toBe("of the gate");
    expect(readdirSync(installed.dataDir).sort()).toEqual(["evidence", "known-places"]);
    expect(readdirSync(join(installed.dataDir, "evidence"))).toEqual(["kept.txt"]);
  });

  it("is a remote that was moved back, which is said on the error output as when a stream finds it", async () => {
    const remote = await createRemote(installed.folder, installed.project.repository);
    const project = shopWith({
      ...READS_THE_REPOSITORY,
      gates: [],
      setup: [{ name: "install", command: ["true"] }],
      remote: { url: remote },
    });
    const start = await commitAt(remote, "main");
    const theirs = await pushedElsewhere(installed.folder, remote, "notes.txt", "from the owner");
    expect(await rehearse([project])).toStrictEqual([PASSED]);
    await gitOutput(remote, ["update-ref", "refs/heads/main", start]);

    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await rehearse([project])).toStrictEqual([PASSED]);
    expect(said.mock.calls.map(([line]) => line)).toEqual([
      `boros: The branch main of the remote was moved back, behind where boros knew it to be: the trunk main of boros was at ${theirs} and follows it to ${start} now, and sends nothing there.\n`,
    ]);
  });
});
