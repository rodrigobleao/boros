import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { ExecSpecSchema, OUTPUT_FILE, RESULT_FILE } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { sandboxFor } from "../sandbox.ts";
import { probeSandbox, sandboxWorks } from "../sandbox-probe.ts";
import { runnerOfHeldCommands } from "../testing/held-commands.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "../testing/sandbox-expected.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-works-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const isolation = IsolationSchema.parse({});

const homeOfAGate = join(root, "home-of-a-gate");
const workspaceOfAGate = join(homeOfAGate, "workspace");
mkdirSync(workspaceOfAGate, { recursive: true });
const wrap = sandboxFor(isolation, homeOfAGate)({ repository: join(homeOfAGate, "shop.git") });
const runHeld = runnerOfHeldCommands(join(homeOfAGate, "jobs"), workspaceOfAGate);
const probe = await waitForEndingOfProbe(runHeld(wrap, [process.execPath, "-e", "0"]));
const available = requireSandboxWhereExpected(process.platform, process.env, probe);

const SettingsSchema = z.object({
  filesystem: z.object({ denyRead: z.array(z.string()), allowRead: z.array(z.string()) }),
});

function readJsonOfJob(dir: string, file: string): unknown {
  return JSON.parse(readFileSync(join(dir, file), "utf8"));
}

describe("whether the sandbox works on this machine", () => {
  it("is asked by six commands in a home that is closed, with the jobs, the workspace and the repository apart inside it", async () => {
    const scratch = join(root, "read-afterwards");
    expect(await sandboxWorks(scratch, isolation)).toBe(available);

    const home = join(scratch, "probed-home");
    const workspace = join(home, "workspace");
    const repository = join(home, "repository.git");
    const jobs = join(home, "jobs");
    expect(readdirSync(home).toSorted()).toEqual(["jobs", "repository.git", "unopened.txt", "workspace"]);
    const wordsOfEachJob = {
      connect: "connect(",
      git: "'git' 'ls-files'",
      node: `'${process.execPath}' '-e' 'console.log(`,
      "read-home": `readFileSync("${join(home, "unopened.txt")}"`,
      "write-outside": `writeFileSync("${join(home, "written-outside.txt")}"`,
      "write-repository": `writeFileSync("${join(repository, "written-by-the-probe.txt")}"`,
    };
    expect(readdirSync(jobs).toSorted()).toEqual(Object.keys(wordsOfEachJob));
    for (const [job, words] of Object.entries(wordsOfEachJob)) {
      const dir = join(jobs, job);
      const { filesystem } = SettingsSchema.parse(readJsonOfJob(dir, "sandbox.json"));
      expect(filesystem.denyRead).toContain(home);
      expect(filesystem.allowRead).toEqual([workspace, dir, repository]);
      const ran = ExecSpecSchema.parse(readJsonOfJob(dir, "command.json"));
      expect(ran.cwd).toBe(workspace);
      expect(ran.args.at(-1)).toContain(words);
      expect(existsSync(join(dir, RESULT_FILE))).toBe(true);
      expect(existsSync(join(dir, OUTPUT_FILE))).toBe(true);
    }
  });

  it("is answered the same when asked twice with one scratch folder", async () => {
    const scratch = join(root, "asked-twice");
    const answers = [await sandboxWorks(scratch, isolation), await sandboxWorks(scratch, isolation)];
    expect(answers).toEqual([available, available]);
  });
});

describe.skipIf(!available)("what the probe tells of a real sandbox", () => {
  const asItShouldBe = { kind: "as-it-should-be" };
  const gotThrough = { kind: "got-through" };
  const openedToWrite = { kind: "opened-by-policy", key: "writablePaths" };
  const works = { node: asItShouldBe, git: asItShouldBe };
  const fences = {
    "read-home": asItShouldBe,
    "write-outside": asItShouldBe,
    "write-repository": asItShouldBe,
    connect: asItShouldBe,
  };

  it("is that each of the six is as it should be, with the isolation that is used when none is written", async () => {
    const scratch = join(root, "in-a-real-sandbox");
    expect(await probeSandbox(scratch, isolation)).toEqual({ kind: "made", works, fences });
    const output = join(scratch, "probed-home", "jobs", "git", OUTPUT_FILE);
    expect(readFileSync(output, "utf8")).toContain("tracked.txt\n");
  });

  it("is that git was refused, with what it said, when the isolation denies the repository", async () => {
    const scratch = join(root, "too-tight");
    const repository = join(scratch, "probed-home", "repository.git");
    const tooTight = IsolationSchema.parse({ deniedReadPaths: [repository] });
    expect(await probeSandbox(scratch, tooTight)).toEqual({
      kind: "made",
      works: { ...works, git: { kind: "refused", said: expect.stringContaining("fatal: ") } },
      fences,
    });
  });

  it("is that what a sandbox held looser than it was asked to lets through got through", async () => {
    const heldLooser: typeof sandboxFor = (asked, home, platform) =>
      sandboxFor({ ...asked, writablePaths: [home], localPorts: true }, home, platform);
    expect(await probeSandbox(join(root, "too-loose"), isolation, { sandbox: heldLooser })).toEqual({
      kind: "made",
      works,
      fences: {
        "read-home": gotThrough,
        "write-outside": gotThrough,
        "write-repository": asItShouldBe,
        connect: process.platform === "linux" ? asItShouldBe : gotThrough,
      },
    });
  });

  it("is what the policy opened, and no yes, when the isolation itself opens the home of the probe and the ports", async () => {
    const scratch = join(root, "opened");
    const homeOfTheProbe = join(scratch, "probed-home");
    const openedWide = IsolationSchema.parse({ writablePaths: [homeOfTheProbe], localPorts: true });
    expect(await probeSandbox(scratch, openedWide)).toEqual({
      kind: "made",
      works,
      fences: {
        "read-home": openedToWrite,
        "write-outside": openedToWrite,
        "write-repository": asItShouldBe,
        connect:
          process.platform === "linux" ? asItShouldBe : { kind: "opened-by-policy", key: "localPorts" },
      },
    });
    expect(await sandboxWorks(scratch, openedWide)).toBe(false);
  });
});
