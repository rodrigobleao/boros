import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { WHAT_TO_RUN_INSIDE_A_RUN } from "../run-sandbox.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const SENTENCE_INSIDE_A_RUN =
  "pnpm verify and pnpm test cannot pass in the sandbox of a run: run pnpm lint, pnpm typecheck and the tests of your change one file at a time, as in pnpm exec vitest run packages/kernel/src/plan/tests/risk.test.ts; the forge runs the mutation check and the whole verification once, on the whole change, and what they find comes back to a run.\n";

const GUIDE = readFileSync(join(REPOSITORY_ROOT, "AGENTS.md"), "utf8");
const [, GUIDE_FROM_THE_SANDBOX_ON = ""] = GUIDE.split("\n## In a sandbox\n");
const [GUIDE_IN_A_SANDBOX = ""] = GUIDE_FROM_THE_SANDBOX_ON.split("\n## ");

const ScriptsSchema = z.object({ scripts: z.object({ verify: z.string(), test: z.string() }) });
const scripts = ScriptsSchema.parse(
  JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package.json"), "utf8")),
).scripts;

// The programs the scripts start after the guard stand in for the real ones, which would run the whole suite.
const folderOfStandIns = mkdtempSync(join(tmpdir(), "boros-verify-run-sandbox-"));
afterAll(() => rmSync(folderOfStandIns, { recursive: true, force: true }));
for (const program of ["pnpm", "vitest"]) {
  writeFileSync(join(folderOfStandIns, program), `#!/bin/sh\necho "went on to ${program} $*"\n`);
  chmodSync(join(folderOfStandIns, program), 0o755);
}
const searchPath = `${folderOfStandIns}:${dirname(process.execPath)}:/usr/bin:/bin`;

function startScript(name: keyof typeof scripts, marks: Readonly<Record<string, string>>) {
  return spawnSync("/bin/sh", ["-c", scripts[name]], {
    cwd: REPOSITORY_ROOT,
    env: { PATH: searchPath, ...marks },
    encoding: "utf8",
  });
}

describe.each(["verify", "test"] as const)("the script %s", (name) => {
  it("ends at once inside a run, with one sentence that says what to run instead", () => {
    const script = startScript(name, { CLAUDECODE: "1", SANDBOX_RUNTIME: "1" });

    expect(script.stderr).toBe(SENTENCE_INSIDE_A_RUN);
    expect(script.stdout).toBe("");
    expect(script.status).toBe(1);
  });

  it("goes on, saying nothing of a run, outside one", () => {
    const script = startScript(name, { SANDBOX_RUNTIME: "1" });

    expect(script.stderr).toBe("");
    expect(script.stdout).toMatch(/^went on to (pnpm run lint|vitest run)\n/);
    expect(script.status).toBe(0);
  });
});

describe("the guide of the repository, under In a sandbox", () => {
  it.each([
    [
      "that the mutation check is the forge's to run",
      "Do not run the mutation check before it refused your work: the forge runs it once on the whole change, after the last step, and a refusal comes back to a run.",
    ],
    [
      "when to run that check, for which files and how",
      "When that check sent you back, run it on the files its refusal named, and on no others: write `git diff --merge-base main -- <files>` to a file under `$TMPDIR`, then run `pnpm mutation --patch <that file>`.",
    ],
    [
      "to wait for the verdict of that check before it hands the work over",
      "Wait for its last line, which is to read the command to its end, since its verdict comes last: mend what it names and hand the work over only then, or say in your answer that the time of the run did not allow it.",
    ],
    [
      "which tests to run",
      "Run `pnpm lint`, `pnpm typecheck`, `pnpm rules` and the tests of the files you changed and the tests you wrote, one file at a time, as in `pnpm exec vitest run packages/kernel/src/plan/tests/risk.test.ts`, and not a whole package or the whole suite: several runs share one machine.",
    ],
    [
      "how to wait for a command",
      "Run a command and read its end: do not wait with `sleep` or a loop for a command you started.",
    ],
  ])("tells a run %s", (_subject, told) => {
    expect(GUIDE_IN_A_SANDBOX).toContain(told);
  });
});

describe("what a run reads before it hands its work over", () => {
  it.each([
    ["the guide of the repository", GUIDE],
    ["the sentence that ends a script", WHAT_TO_RUN_INSIDE_A_RUN],
  ])("does not order the mutation check of the whole change: %s", (_text, told) => {
    expect(told).not.toContain("pnpm mutation --since");
  });
});
