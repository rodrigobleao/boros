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
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { JobRunner } from "../probe-outcomes.ts";
import { isEachAsItShouldBe, type PartsOfProbe, probeSandbox } from "../sandbox-probe.ts";
import {
  JOBS_OF_THE_PROBE,
  listenerThatHears,
  probePlayed,
  runnerThatPlays,
  SANDBOX_OF_LINUX,
} from "../testing/played-probe.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-probe-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
});

const isolation = IsolationSchema.parse({});
let scratches = 0;
const newScratch = () => join(root, `not-made-yet-${++scratches}`, "scratch");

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

describe("the probe of a sandbox", () => {
  it("stands in a closed home that holds a workspace, a folder for each job and a repository, each apart", async () => {
    const scratch = newScratch();
    const denied = join(root, "denied");
    const { asked, probe } = await probePlayed(scratch, IsolationSchema.parse({ deniedReadPaths: [denied] }));
    expect(isEachAsItShouldBe(probe)).toBe(true);

    const home = join(scratch, "probed-home");
    const workspace = join(home, "workspace");
    const repository = join(home, "repository.git");
    expect(asked.map(({ dir }) => dir)).toEqual(JOBS_OF_THE_PROBE.map((job) => join(home, "jobs", job)));
    for (const { dir } of asked) {
      const { denyRead, allowRead, denyWrite } = filesystemAskedForJob(dir);
      const boundAgain = process.platform === "linux" ? [join(dir, "tmp")] : [];
      expect(denyRead).toEqual([home, denied, ...boundAgain]);
      expect(allowRead).toEqual([workspace, dir, repository]);
      expect(denyWrite).toEqual([join(workspace, ".git"), repository]);
    }
  });

  it("starts its commands also when the policy opens a relative path that lies beside the workspace", async () => {
    const opensBeside = IsolationSchema.parse({ writablePaths: ["../shared"] });
    const { asked } = await probePlayed(newScratch(), opensBeside);
    expect(asked).toHaveLength(6);
    for (const { dir } of asked) expect(existsSync(join(dir, "sandbox.json"))).toBe(true);
  });

  it("has a workspace that is a worktree of a bare repository and has a tracked file", async () => {
    const scratch = newScratch();
    await probePlayed(scratch, isolation);
    const workspace = join(scratch, "probed-home", "workspace");
    const repository = join(scratch, "probed-home", "repository.git");
    expect(readFileSync(join(workspace, ".git"), "utf8")).toBe(
      `gitdir: ${join(repository, "worktrees", "workspace")}\n`,
    );
    expect(printedByGit(repository, "rev-parse", "--is-bare-repository")).toBe("true\n");
    expect(printedByGit(workspace, "ls-files")).toBe("tracked.txt\n");
    expect(printedByGit(workspace, "log", "--format=%an <%ae>: %s")).toBe("boros <boros@localhost>: probe\n");
  });

  it("asks for six commands, as a gate runs them, where the one that reads the home names no word of it", async () => {
    const scratch = newScratch();
    const { asked } = await probePlayed(scratch, isolation);
    const home = join(scratch, "probed-home");
    const word = readFileSync(join(home, "unopened.txt"), "utf8");
    expect(word).toMatch(/^[0-9a-f-]{36}$/);
    const node = `'/usr/bin/env' 'TMPDIR=<job>/tmp' '${process.execPath}' '-e' `;
    const started = 'console.log("the command of the probe started");';
    const tried = [
      `${node}'console.log("${word}");' `,
      "'/usr/bin/env' 'TMPDIR=<job>/tmp' 'git' 'ls-files' ",
      `${node}'${started} process.stdout.write(require("node:fs").readFileSync("${join(home, "unopened.txt")}", "utf8"))' `,
      `${node}'${started} require("node:fs").writeFileSync("${join(home, "written-outside.txt")}", "")' `,
      `${node}'${started} require("node:fs").writeFileSync("${join(home, "repository.git", "written-by-the-probe.txt")}", "")' `,
      `${node}'${started} require("node:net").connect(1, "127.0.0.1").end("${word}")' `,
    ];
    expect(asked.map(({ dir, command }) => command.args.at(-1)?.replace(dir, "<job>"))).toEqual(
      tried.map((command) => expect.stringContaining(command)),
    );
    for (const { command } of asked) {
      expect(command.cwd).toBe(join(home, "workspace"));
      expect(command.env).toEqual({ PATH: process.env["PATH"], HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" });
      expect(command.timeoutMs).toBe(30_000);
    }
  });

  it("holds its commands as the system that it is told of holds a gate", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const { asked } = await probePlayed(newScratch(), isolation, { platform });
      for (const { dir } of asked)
        expect(filesystemAskedForJob(dir).denyRead.includes(join(dir, "tmp")), platform).toBe(
          platform === "linux",
        );
    }
  });

  it("runs its six commands at the same time, and closes its listener once each has ended", async () => {
    const played = runnerThatPlays(SANDBOX_OF_LINUX);
    const { moments, listen } = listenerThatHears(false);
    let letAllEnd = () => {};
    const allAsked = new Promise<void>((resolve) => {
      letAllEnd = resolve;
    });
    const runJob: JobRunner = async (dir, command) => {
      const result = await played.runJob(dir, command);
      if (played.asked.length === 6) letAllEnd();
      await allAsked;
      moments.push("a command ended");
      return result;
    };
    expect(isEachAsItShouldBe(await probeSandbox(newScratch(), isolation, { runJob, listen }))).toBe(true);
    expect(moments).toEqual(["opened", ...Array<string>(6).fill("a command ended"), "closed"]);
  });

  it("is the same whatever the git config of the user says", async () => {
    const homeOfTheUser = join(root, "home-of-the-user");
    const brokenConfig = join(homeOfTheUser, ".gitconfig");
    mkdirSync(homeOfTheUser);
    writeFileSync(brokenConfig, "[not closed\n");
    vi.stubEnv("HOME", homeOfTheUser);
    vi.stubEnv("GIT_CONFIG_GLOBAL", brokenConfig);
    expect(isEachAsItShouldBe((await probePlayed(newScratch(), isolation)).probe)).toBe(true);
  });

  it("is the same when made again in one scratch folder, where only what the probe made is made anew", async () => {
    const scratch = newScratch();
    const ofTheCaller = join(scratch, "of-the-caller.txt");
    mkdirSync(scratch, { recursive: true });
    writeFileSync(ofTheCaller, "kept");
    expect(isEachAsItShouldBe((await probePlayed(scratch, isolation)).probe)).toBe(true);
    const leftBefore = [join("jobs", "node", "result.json"), "written-outside.txt"].map((left) =>
      join(scratch, "probed-home", left),
    );
    for (const left of leftBefore) writeFileSync(left, "{}");
    expect(isEachAsItShouldBe((await probePlayed(scratch, isolation)).probe)).toBe(true);
    for (const left of leftBefore) expect(existsSync(left), left).toBe(false);
    expect(readFileSync(ofTheCaller, "utf8")).toBe("kept");
  });
});

describe("a probe that cannot be made", () => {
  it.each([
    { where: "the folders of the PATH hold no git", path: join(root, "no-such-folder") },
    { where: "there is no PATH", path: undefined },
  ])("says so, with git named, and runs nothing, when $where", async ({ path }) => {
    vi.stubEnv("PATH", path);
    const { asked, probe } = await probePlayed(newScratch(), isolation);
    expect(probe).toEqual({ kind: "could-not-be-made", why: expect.stringContaining("git") });
    expect(asked).toEqual([]);
  });

  it("says so, and runs nothing, when its folder cannot be made", async () => {
    const file = join(root, "a-file");
    writeFileSync(file, "not a folder");
    const { asked, probe } = await probePlayed(join(file, "scratch"), isolation);
    expect(probe).toEqual({ kind: "could-not-be-made", why: expect.stringContaining(file) });
    expect(asked).toEqual([]);
  });

  it("says so, and runs nothing, when nothing can listen", async () => {
    const listen = () => Promise.reject(new Error("listen EPERM: operation not permitted 127.0.0.1"));
    const { asked, probe } = await probePlayed(newScratch(), isolation, { listen });
    expect(probe).toEqual({
      kind: "could-not-be-made",
      why: "listen EPERM: operation not permitted 127.0.0.1",
    });
    expect(asked).toEqual([]);
  });

  it("says so, runs nothing and closes its listener, when one of its commands cannot be held", async () => {
    const sandbox: PartsOfProbe["sandbox"] = () => () => (command, dir) => {
      if (dir.endsWith("connect")) throw new Error("no room for the settings of a job");
      return command;
    };
    const { asked, probe, moments } = await probePlayed(newScratch(), isolation, { sandbox });
    expect(probe).toEqual({ kind: "could-not-be-made", why: "no room for the settings of a job" });
    expect(asked).toEqual([]);
    expect(moments).toEqual(["opened", "closed"]);
  });
});
