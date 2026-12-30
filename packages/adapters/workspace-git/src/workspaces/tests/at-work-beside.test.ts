import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { createRepository } from "../../testing/index.ts";
import { gone, locked, onRecord } from "../../testing/left-at-work.ts";
import type { OtherBoros } from "../at-work.ts";

vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), "boros-at-work-beside-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");

let cases = 0;
let folder: string;
let repository: string;
let project: ProjectConfig;
let started: ChildProcess[];

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  started = [];
});

afterEach(() => {
  for (const child of started) child.kill("SIGKILL");
});

function boros(otherBoros?: OtherBoros): GitWorkspaces {
  const dir = join(folder, "workspaces");
  return new GitWorkspaces(dir, undefined, undefined, undefined, undefined, otherBoros);
}

async function startGitThatStaysAtWork(): Promise<ChildProcess> {
  const child = spawn("git", ["cat-file", "--batch"], {
    cwd: repository,
    stdio: ["pipe", "ignore", "ignore"],
  });
  started.push(child);
  await once(child, "spawn");
  return child;
}

describe("a git at work in a repository where another boros may be at work", () => {
  it("is ended when its boros is gone, and left alone when its boros is there, and the shared locks stay", async () => {
    const orphan = await startGitThatStaysAtWork();
    const living = await startGitThatStaysAtWork();
    await boros().trunkHead(project);
    const forgotten = onRecord(repository, orphan, await gone());
    const kept = onRecord(repository, living, process.pid);
    const held = locked([join(repository, "packed-refs.lock"), join(repository, "refs/heads/main.lock")]);
    const ended = once(orphan, "exit");

    await boros("may be at work").trunkHead(project);
    expect(await ended).toEqual([null, "SIGKILL"]);
    expect([living.exitCode, living.signalCode]).toEqual([null, null]);
    expect([forgotten, kept].map((record) => existsSync(record))).toEqual([false, true]);
    expect(held.map((lock) => existsSync(lock))).toEqual([true, true]);
  });

  it("is ended by two that start at the same time, though each finds the record that the other takes away", async () => {
    await boros().trunkHead(project);
    const orphan = await startGitThatStaysAtWork();
    const records = [onRecord(repository, orphan, await gone()), onRecord(repository, orphan, await gone())];
    const ended = once(orphan, "exit");

    const both = [boros("may be at work"), boros("may be at work")];
    await Promise.all(both.map((each) => each.trunkHead(project)));
    expect(await ended).toEqual([null, "SIGKILL"]);
    expect(records.filter((record) => existsSync(record))).toEqual([]);
  });
});

describe("a git left at work that the signal does not end", () => {
  let orphan: ChildProcess;
  let record: string;
  let lock: string;
  let waited: number[];

  beforeEach(async () => {
    await boros().trunkHead(project);
    orphan = await startGitThatStaysAtWork();
    record = onRecord(repository, orphan, await gone());
    [lock = ""] = locked([join(repository, "packed-refs.lock")]);
    waited = [];
  });

  afterEach(() => vi.restoreAllMocks());

  function answerSignalWith(answer: () => true): void {
    const kill = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((pid, signal) =>
      signal === "SIGKILL" && pid === orphan.pid ? answer() : kill(pid, signal),
    );
  }

  function refuseSignalWith(code: string): void {
    answerSignalWith(() => {
      throw Object.assign(new Error(`kill ${code}`), { code, syscall: "kill" });
    });
  }

  function borosWithShortWaits(): GitWorkspaces {
    const pause = async (ms: number) => {
      waited.push(ms);
    };
    const waits = { pausesMs: [20, 100], pause };
    return new GitWorkspaces(join(folder, "workspaces"), undefined, undefined, waits);
  }

  it.each([
    [
      "with what the system said when it refused the signal",
      () => refuseSignalWith("EPERM"),
      " The system said: kill EPERM",
    ],
    ["with no more words when the system took the signal", () => answerSignalWith(() => true), ""],
  ])("fails the order %s, and its record and the locks stay", async (_name, playSignal, added) => {
    playSignal();
    const stays = `A git that an earlier boros left at work in ${repository} could not be ended: process ${orphan.pid}.`;
    await expect(borosWithShortWaits().trunkHead(project)).rejects.toThrow(new Error(`${stays}${added}`));
    expect(waited).toEqual([20, 100]);
    expect([record, lock].map((file) => existsSync(file))).toEqual([true, true]);
  });

  it("is no failure when the system knows no such process: the order goes on, and waits for nothing", async () => {
    refuseSignalWith("ESRCH");
    await borosWithShortWaits().trunkHead(project);
    expect(waited).toEqual([]);
    expect([record, lock].map((file) => existsSync(file))).toEqual([false, false]);
  });
});

describe("a git that a dead boros left at work in the workspace of a stream that is discarded", () => {
  it("is ended first, also when the folder of the workspace is gone", async () => {
    const { path } = await boros().prepare(project, stream);
    const data = join(repository, "worktrees", stream);
    const orphan = await startGitThatStaysAtWork();
    onRecord(data, orphan, await gone());
    const ended = once(orphan, "exit");
    rmSync(path, { recursive: true });

    await boros().discard(project, stream);
    expect(await ended).toEqual([null, "SIGKILL"]);
    expect(existsSync(data)).toBe(false);
  });
});
