import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { OUTPUT_FILE } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxFor } from "../sandbox.ts";
import {
  type CommandLine,
  runnerOfHeldCommands,
  scriptThatPrintsFile,
  scriptThatWritesFile,
} from "../testing/held-commands.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "../testing/sandbox-expected.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-job-and-repository-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const source = join(home, "source");
const workspace = join(home, "workspaces", "stream-1");
const evidence = join(home, "evidence", "stream-1");
const repositories = join(home, "repositories");
const repository = join(repositories, "shop.git");
const repositoryOfAnother = join(repositories, "books.git");
const deniedInRepository = join(repository, "denied.txt");
const notes = join(home, "notes.txt");
const REF_TO_MOVE = "refs/heads/to-move";

const NO_GLOBAL_GIT_CONFIG = { GIT_CONFIG_GLOBAL: "/dev/null" };

function runGitOutsideTheSandbox(folder: string, ...args: string[]): string {
  const identity = ["-c", "user.name=boros", "-c", "user.email=boros@localhost"];
  const env = { PATH: process.env["PATH"], ...NO_GLOBAL_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: "1" };
  return execFileSync("git", ["-C", folder, ...identity, ...args], { encoding: "utf8", env }).trim();
}

for (const folder of [join(source, "src"), evidence, repositories]) mkdirSync(folder, { recursive: true });
writeFileSync(notes, "a note of the home");
writeFileSync(join(source, "README.md"), "A shop.\n");
writeFileSync(join(source, "src", "price.txt"), "10\n");
runGitOutsideTheSandbox(source, "init", "--quiet", "--initial-branch=main");
runGitOutsideTheSandbox(source, "add", "--all");
runGitOutsideTheSandbox(source, "commit", "--quiet", "--message=feat: a shop");
runGitOutsideTheSandbox(source, "commit", "--quiet", "--allow-empty", "--message=feat: a second commit");
for (const bare of [repository, repositoryOfAnother])
  runGitOutsideTheSandbox(source, "clone", "--quiet", "--bare", source, bare);
runGitOutsideTheSandbox(repository, "update-ref", REF_TO_MOVE, "main");
runGitOutsideTheSandbox(repository, "worktree", "add", "--quiet", "-b", "boros/stream-1", workspace, "main");
writeFileSync(deniedInRepository, "a denied file of the repository");

const isolation = IsolationSchema.parse({ deniedReadPaths: [deniedInRepository] });
const wrap = sandboxFor(isolation, home)({ repository });
const runHeld = runnerOfHeldCommands(evidence, workspace);
const holdScript = (script: string) => runHeld(wrap, [process.execPath, "-e", script]);
const holdGit = (...args: string[]) => runHeld(wrap, ["git", ...args], NO_GLOBAL_GIT_CONFIG);

const ENDED_WELL = { exitCode: 0, timedOut: false, tookMs: expect.any(Number) };

function contentOfEachFile(folder: string): [string, string][] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted()
    .map((path) => [path, readFileSync(path, "base64")]);
}

const probe = await waitForEndingOfProbe(holdScript("process.exit(0)"));
const available = requireSandboxWhereExpected(process.platform, process.env, probe);

describe.skipIf(!available)("a gate whose job and whose repository lie in the closed home", () => {
  it("runs node as its command, which ends with 0 and leaves its output in the folder of the job", async () => {
    const { dir, result } = await holdScript('console.log("the gate ran")');
    expect(result).toEqual(ENDED_WELL);
    expect(readFileSync(join(dir, OUTPUT_FILE), "utf8")).toBe("the gate ran\n");
  });

  it("writes in the temporary folder of its job, and nowhere else in the folder of the job", async () => {
    const inTemporaryFolder = 'require("node:path").join(process.env.TMPDIR, "scratch.txt")';
    const written = await holdScript(`require("node:fs").writeFileSync(${inTemporaryFolder}, "scratch")`);
    expect(written.result).toEqual(ENDED_WELL);
    expect(readFileSync(join(written.dir, "tmp", "scratch.txt"), "utf8")).toBe("scratch");

    const besideIt = 'require("node:path").join(process.env.TMPDIR, "..", "planted.txt")';
    const refused = await holdScript(`require("node:fs").writeFileSync(${besideIt}, "planted")`);
    expect(refused.result?.exitCode).toBeGreaterThan(0);
    expect(existsSync(join(refused.dir, "planted.txt"))).toBe(false);
  });

  it("lists with git the files of its workspace, which is a worktree of the repository", async () => {
    const { result, output } = await holdGit("ls-files");
    expect(result).toEqual(ENDED_WELL);
    expect(output).toContain("README.md\nsrc/price.txt\n");
  });

  it("cannot write the repository, by a plain write or by a git that moves a ref", async () => {
    const before = contentOfEachFile(repository);
    const planted = await holdScript(scriptThatWritesFile(join(repository, "planted.txt")));
    expect(planted.result?.exitCode).toBeGreaterThan(0);

    const movesTheRef: CommandLine = ["update-ref", REF_TO_MOVE, "main~1"];
    const moved = await holdGit(...movesTheRef);
    expect(moved.result?.exitCode).toBeGreaterThan(0);
    expect(contentOfEachFile(repository)).toEqual(before);

    runGitOutsideTheSandbox(workspace, ...movesTheRef);
    expect(contentOfEachFile(repository)).not.toEqual(before);
  });

  it("cannot write the repository inside a folder that the isolation lets it write", async () => {
    const writesBesideIt = sandboxFor({ ...isolation, writablePaths: [repositories] }, home)({ repository });
    const beside = join(repositories, "beside.txt");
    const inside = join(repository, "inside.txt");
    const allowed = await runHeld(writesBesideIt, [process.execPath, "-e", scriptThatWritesFile(beside)]);
    expect(allowed.result).toEqual(ENDED_WELL);
    const refused = await runHeld(writesBesideIt, [process.execPath, "-e", scriptThatWritesFile(inside)]);
    expect(refused.result?.exitCode).toBeGreaterThan(0);
    expect(existsSync(inside)).toBe(false);
  });

  it("reads no other file of the home, of another job, of another project or that the isolation denies", async () => {
    const another = await holdScript('console.log("printed by another job")');
    expect(another.result).toEqual(ENDED_WELL);
    const closed = [
      notes,
      join(another.dir, OUTPUT_FILE),
      join(repositoryOfAnother, "HEAD"),
      deniedInRepository,
    ];
    for (const path of closed) {
      const { result, output } = await holdScript(scriptThatPrintsFile(path));
      expect(result?.exitCode, path).toBeGreaterThan(0);
      expect(output, path).not.toContain(readFileSync(path, "utf8").trim());
    }
  });
});
