import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import type { ExecResult, ExecSpec } from "@boros/jobs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { canSandboxHoldGate, type JobRunner, tryGateInSandbox } from "./sandbox-probe.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-probe-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
});

const isolation = IsolationSchema.parse({});
let scratches = 0;
const newScratch = () => join(root, `not-made-yet-${++scratches}`, "scratch");

const ENDED_WELL: ExecResult = { exitCode: 0, timedOut: false };
const REFUSED: ExecResult = { exitCode: 134, timedOut: false };
const STOPPED_BY_ITS_TIME_LIMIT: ExecResult = { exitCode: null, timedOut: true };

type Asked = { readonly dir: string; readonly command: ExecSpec };

function runnerThatAnswers(node: ExecResult | undefined, git: ExecResult | undefined) {
  const asked: Asked[] = [];
  const runJob: JobRunner = async (dir, command) => {
    asked.push({ dir, command });
    return command.args.at(-1)?.includes("'git' 'ls-files'") ? git : node;
  };
  return { asked, runJob };
}

const PathsSchema = z.array(z.string());
const SettingsSchema = z.object({
  filesystem: z.object({ denyRead: PathsSchema, allowRead: PathsSchema, denyWrite: PathsSchema }),
});

function filesystemAskedForJob(dir: string) {
  return SettingsSchema.parse(JSON.parse(readFileSync(join(dir, "sandbox.json"), "utf8"))).filesystem;
}

function printedByGit(cwd: string, ...args: string[]): string {
  const env = { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null" };
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

describe("whether a sandbox can hold a gate", () => {
  it("is asked in a closed home that holds a workspace, a folder for each job and a repository, each apart", async () => {
    const scratch = newScratch();
    const denied = join(root, "denied");
    const { asked, runJob } = runnerThatAnswers(ENDED_WELL, ENDED_WELL);
    const handed = IsolationSchema.parse({ deniedReadPaths: [denied] });
    expect(await canSandboxHoldGate(scratch, handed, runJob)).toBe(true);

    const home = join(scratch, "probed-home");
    const workspace = join(home, "workspace");
    const repository = join(home, "repository.git");
    const jobs = [join(home, "jobs", "node"), join(home, "jobs", "git")];
    expect(asked.map(({ dir }) => dir)).toEqual(jobs);
    for (const dir of jobs) {
      const { denyRead, allowRead, denyWrite } = filesystemAskedForJob(dir);
      const boundAgain = process.platform === "linux" ? [join(dir, "tmp")] : [];
      expect(denyRead).toEqual([home, denied, ...boundAgain]);
      expect(allowRead).toEqual([workspace, dir, repository]);
      expect(denyWrite).toEqual([join(workspace, ".git"), repository]);
    }
  });

  it("is asked with a workspace that is a worktree of a bare repository and has a tracked file", async () => {
    const scratch = newScratch();
    await canSandboxHoldGate(scratch, isolation, runnerThatAnswers(ENDED_WELL, ENDED_WELL).runJob);
    const workspace = join(scratch, "probed-home", "workspace");
    const repository = join(scratch, "probed-home", "repository.git");
    expect(readFileSync(join(workspace, ".git"), "utf8")).toBe(
      `gitdir: ${join(repository, "worktrees", "workspace")}\n`,
    );
    expect(printedByGit(repository, "rev-parse", "--is-bare-repository")).toBe("true\n");
    expect(printedByGit(workspace, "ls-files")).toBe("tracked.txt\n");
    expect(printedByGit(workspace, "log", "--format=%an <%ae>: %s")).toBe("boros <boros@localhost>: probe\n");
  });

  it("is asked of node doing nothing and of git listing the tracked files, as a gate runs them", async () => {
    const scratch = newScratch();
    const { asked, runJob } = runnerThatAnswers(ENDED_WELL, ENDED_WELL);
    await canSandboxHoldGate(scratch, isolation, runJob);
    const home = join(scratch, "probed-home");
    expect(asked.map(({ dir, command }) => command.args.at(-1)?.replace(dir, "<job>"))).toEqual([
      expect.stringContaining(`'/usr/bin/env' 'TMPDIR=<job>/tmp' '${process.execPath}' '-e' '0' `),
      expect.stringContaining("'/usr/bin/env' 'TMPDIR=<job>/tmp' 'git' 'ls-files' "),
    ]);
    for (const { command } of asked) {
      expect(command.cwd).toBe(join(home, "workspace"));
      expect(command.env).toEqual({ PATH: process.env["PATH"], HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" });
      expect(command.timeoutMs).toBe(30_000);
    }
  });

  it.each([
    { says: "yes when both commands end with 0", node: ENDED_WELL, git: ENDED_WELL, answer: true },
    { says: "no when only node fails", node: REFUSED, git: ENDED_WELL, answer: false },
    { says: "no when only git fails", node: ENDED_WELL, git: REFUSED, answer: false },
    { says: "no when both fail", node: REFUSED, git: REFUSED, answer: false },
    { says: "no when git runs out of time", node: ENDED_WELL, git: STOPPED_BY_ITS_TIME_LIMIT, answer: false },
    { says: "no when node ends without saying how", node: undefined, git: ENDED_WELL, answer: false },
  ])("is $says", async ({ node, git, answer }) => {
    const { asked, runJob } = runnerThatAnswers(node, git);
    expect(await canSandboxHoldGate(newScratch(), isolation, runJob)).toBe(answer);
    expect(asked).toHaveLength(2);
  });

  it("is no when a command cannot be run at all, and the trial says why", async () => {
    const cannotRun: JobRunner = () => Promise.reject(new Error("no process may be started here"));
    expect(await canSandboxHoldGate(newScratch(), isolation, cannotRun)).toBe(false);
    expect(await tryGateInSandbox(newScratch(), isolation, cannotRun)).toEqual({
      kind: "could-not-run",
      why: "no process may be started here",
    });
  });

  it.each([
    { where: "the folders of the PATH hold no git", path: join(root, "no-such-folder") },
    { where: "there is no PATH", path: undefined },
  ])("is no, and nothing is run, when $where", async ({ path }) => {
    vi.stubEnv("PATH", path);
    const { asked, runJob } = runnerThatAnswers(ENDED_WELL, ENDED_WELL);
    expect(await canSandboxHoldGate(newScratch(), isolation, runJob)).toBe(false);
    expect(asked).toEqual([]);
    expect(await tryGateInSandbox(newScratch(), isolation, runJob)).toEqual({
      kind: "could-not-run",
      why: expect.stringContaining("git"),
    });
  });

  it("is no, and nothing is run, when the scratch folder cannot be made", async () => {
    const file = join(root, "a-file");
    writeFileSync(file, "not a folder");
    const { asked, runJob } = runnerThatAnswers(ENDED_WELL, ENDED_WELL);
    expect(await canSandboxHoldGate(join(file, "scratch"), isolation, runJob)).toBe(false);
    expect(asked).toEqual([]);
  });

  it("is the same whatever the git config of the user says", async () => {
    const homeOfTheUser = join(root, "home-of-the-user");
    const brokenConfig = join(homeOfTheUser, ".gitconfig");
    mkdirSync(homeOfTheUser);
    writeFileSync(brokenConfig, "[not closed\n");
    vi.stubEnv("HOME", homeOfTheUser);
    vi.stubEnv("GIT_CONFIG_GLOBAL", brokenConfig);
    const { runJob } = runnerThatAnswers(ENDED_WELL, ENDED_WELL);
    expect(await canSandboxHoldGate(newScratch(), isolation, runJob)).toBe(true);
  });

  it("is the same when asked again in one scratch folder, where only what the probe made is made anew", async () => {
    const scratch = newScratch();
    const ofTheCaller = join(scratch, "of-the-caller.txt");
    mkdirSync(scratch, { recursive: true });
    writeFileSync(ofTheCaller, "kept");
    const { asked, runJob } = runnerThatAnswers(ENDED_WELL, ENDED_WELL);
    expect(await canSandboxHoldGate(scratch, isolation, runJob)).toBe(true);
    const leftByTheJob = join(scratch, "probed-home", "jobs", "node", "result.json");
    writeFileSync(leftByTheJob, "{}");
    expect(await canSandboxHoldGate(scratch, isolation, runJob)).toBe(true);
    expect(asked).toHaveLength(4);
    expect(existsSync(leftByTheJob)).toBe(false);
    expect(readFileSync(ofTheCaller, "utf8")).toBe("kept");
  });
});
