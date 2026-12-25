import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..");
const SENTENCE_INSIDE_A_RUN =
  "pnpm verify and pnpm test cannot pass in the sandbox of a run: run pnpm lint, pnpm typecheck and the tests of your change one file at a time, as in pnpm exec vitest run packages/kernel/src/work/risk.test.ts; then run pnpm mutation --since main, which tells which wrong changes to the lines you changed no test notices, the way the mutation check at the forge would; the forge runs the whole verification after you.\n";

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
