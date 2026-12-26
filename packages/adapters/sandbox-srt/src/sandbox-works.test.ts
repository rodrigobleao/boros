import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { ExecSpecSchema, OUTPUT_FILE, RESULT_FILE } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { sandboxFor } from "./sandbox.ts";
import { sandboxWorks } from "./sandbox-probe.ts";
import { runnerOfHeldCommands } from "./testing/held-commands.ts";
import { requireSandboxWhereExpected, waitForEndingOfProbe } from "./testing/sandbox-expected.ts";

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
  it("is asked by node and by git in a home that is closed, with the jobs, the workspace and the repository apart inside it", async () => {
    const scratch = join(root, "read-afterwards");
    expect(await sandboxWorks(scratch, isolation)).toBe(available);

    const home = join(scratch, "probed-home");
    const workspace = join(home, "workspace");
    const repository = join(home, "repository.git");
    const jobs = join(home, "jobs");
    expect(readdirSync(home).toSorted()).toEqual(["jobs", "repository.git", "workspace"]);
    expect(readdirSync(jobs).toSorted()).toEqual(["git", "node"]);
    for (const [job, words] of [
      ["node", `'${process.execPath}' '-e' '0'`],
      ["git", "'git' 'ls-files'"],
    ] as const) {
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

  it.skipIf(!available)(
    "is yes in a real sandbox, where git lists the file that the worktree tracks",
    async () => {
      const scratch = join(root, "in-a-real-sandbox");
      expect(await sandboxWorks(scratch, isolation)).toBe(true);
      const output = join(scratch, "probed-home", "jobs", "git", OUTPUT_FILE);
      expect(readFileSync(output, "utf8")).toContain("tracked.txt\n");
    },
  );
});
