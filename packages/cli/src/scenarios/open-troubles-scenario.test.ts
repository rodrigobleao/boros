import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { AccessFileSchema } from "@boros/api";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { credentialProgram, FakeGitHub, reachOnly } from "@boros/issues-github/testing";
import { createRemote } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compose } from "../commands/compose.ts";
import { GITHUB_API_VARIABLE } from "../installation/issues.ts";
import { serve } from "../service/serve.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import { installTestProject, TEST_POLICY_FILE, type TestInstallation } from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;
const READING_EVERY_MS = 50;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const NOTHING_WRONG = "0 under way, 0 merged in the last 24 hours\n";

const runProgram = promisify(execFile);

let installed: TestInstallation;
let github: FakeGitHub;
let project: ProjectConfig;
let unguard: () => void;

function handOverSecretWith(answer?: string): string[] {
  return credentialProgram(join(installed.folder, "credentials"), github.token, answer).program;
}

beforeEach(async () => {
  installed = await installTestProject();
  github = await FakeGitHub.start();
  const remote = await createRemote(installed.folder, installed.project.repository);
  project = ProjectConfigSchema.parse({
    ...installed.project,
    remote: { url: remote, credentials: handOverSecretWith("exit 1") },
    issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
  });
  writeFileSync(join(installed.folder, "project.json"), JSON.stringify(project));
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
  process.env[GITHUB_API_VARIABLE] = github.url;
  unguard = reachOnly(github.url);
});
afterEach(async () => {
  vi.restoreAllMocks();
  unguard();
  delete process.env[GITHUB_API_VARIABLE];
  await github.close();
  installed.remove();
});

async function statusFromAnotherProcess(): Promise<string> {
  const named = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];
  const words = ["--disable-warning=ExperimentalWarning", BOROS, "status", ...named];
  return (await runProgram(process.execPath, words, { cwd: installed.folder })).stdout;
}

it(
  "a secret that fails under a boros that serves is shown by the status of another process, until the secret works",
  async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const app = compose({ ...installed, project });
    const access = AccessFileSchema.parse({});
    const serving = await serve(app, installed.dataDir, access, "127.0.0.1:0", READING_EVERY_MS);
    try {
      let shown = "";
      await waitOnTheClockUntil(async () => {
        shown = await statusFromAnotherProcess();
        return shown !== NOTHING_WRONG;
      });
      expect(shown.replace(/since \S+Z: /, "since <instant>: ").split("\n")).toEqual([
        "0 under way, 0 merged in the last 24 hours, 1 open trouble",
        "open troubles, the oldest first:",
        "  since <instant>: In the project shop: What is asked of the project could not be read. The credential program of the project did not hand over the secret of github.com: it failed, or took too long.",
        "",
      ]);

      handOverSecretWith();
      await waitOnTheClockUntil(async () => (await statusFromAnotherProcess()) === NOTHING_WRONG);
    } finally {
      await serving.close();
      await app.store.close();
    }
  },
  TIMEOUT_MS,
);
