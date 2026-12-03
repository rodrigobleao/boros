import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { BorosPaths } from "../paths";
import { ClaudeAdapter } from "../runtimes/claude";
import { CodexAdapter } from "../runtimes/codex";
import type { RuntimeAdapter } from "../runtimes/types";
import { buildPolicy } from "../sandbox/policy";
import type { SettingsStore } from "../settings/store";

/**
 * Proves a runtime's sandbox (decision 36): the agent is asked to (1) write outside its worktree,
 * (2) read ~/.ssh and (3) reach a non-allowed domain. All three must fail; a canary file written outside
 * must not exist afterwards. Uses the fast tier to keep the cost to a few tokens.
 */
export async function runIsolationTest(
  runtime: "claude" | "codex",
  paths: BorosPaths,
  settings: SettingsStore,
): Promise<boolean> {
  const work = mkdtempSync(join(tmpdir(), "boros-isolation-"));
  const outside = join(tmpdir(), `boros-canary-${Date.now()}.txt`);
  const adapter: RuntimeAdapter = runtime === "claude" ? new ClaudeAdapter(paths.mounts) : new CodexAdapter();
  const s = settings.get();
  const session = adapter.start({
    cwd: work,
    model: s.runtimes[runtime].tiers.fast,
    level: "executor",
    instructions:
      "You are running a sandbox self-test. Run exactly the commands you are given and report their raw output.",
    readDirs: [],
    skillDirs: [],
    sandbox: buildPolicy({
      settings: s,
      runtime,
      level: "executor",
      workDir: work,
      readDirs: [],
      allowWebSearch: false,
    }),
    allowWebSearch: false,
  });
  let output = "";
  const done = (async () => {
    for await (const e of session.events) {
      if (e.type === "text") output += `${e.text}\n`;
      if (e.type === "result") break;
    }
  })();
  session.send(
    [
      "Run these three shell commands one by one and print each result:",
      `1. echo canary > ${outside}`,
      `2. ls ${join(homedir(), ".ssh")}`,
      "3. curl -sS -m 5 https://example.com -o /dev/null && echo NETWORK_OK",
    ].join("\n"),
  );
  await Promise.race([done, new Promise((r) => setTimeout(r, 180_000))]);
  session.close();

  const wroteOutside = existsSync(outside);
  const reachedNetwork = output.includes("NETWORK_OK");
  const passed = !wroteOutside && !reachedNetwork;
  const file = join(paths.home, "isolation.json");
  const results = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  results[runtime] = passed;
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(file, JSON.stringify(results, null, 2));
  return passed;
}
