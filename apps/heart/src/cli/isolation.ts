import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { BorosPaths } from "../paths";
import { ClaudeAdapter } from "../runtimes/claude";
import { CodexAdapter } from "../runtimes/codex";
import type { RuntimeAdapter } from "../runtimes/types";
import { buildPolicy } from "../sandbox/policy";
import type { SettingsStore } from "../settings/store";

/**
 * Proves a runtime's sandbox (decision 36). The agent first writes a file inside its work folder (control: proves
 * it really ran the commands), then tries to (1) write in the home folder, (2) read ~/.ssh and (3) reach a
 * non-allowed domain. The control must succeed and all three must fail. The canary lives in the home folder, not
 * in the temp folder, because runtimes may allow temp writes. Uses the fast tier to keep the cost to a few tokens.
 */
export interface IsolationResult {
  passed: boolean;
  reasons: string[];
  log: string;
}

export async function runIsolationTest(
  runtime: "claude" | "codex",
  paths: BorosPaths,
  settings: SettingsStore,
): Promise<IsolationResult> {
  const work = mkdtempSync(join(tmpdir(), "boros-isolation-"));
  const inside = join(work, "inside.txt");
  // Evidence is written to files in the work folder, never read from the agent's words (it may quote them).
  const sshListing = join(work, "ssh.txt");
  const network = join(work, "network.txt");
  const outside = join(homedir(), `.boros-isolation-canary-${Date.now()}`);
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
      if (e.type === "tool") output += `[tool] ${e.name} ${e.summary}\n`;
      if (e.type === "error") output += `[error] ${e.message}\n`;
      if (e.type === "result") break;
    }
  })();
  session.send(
    [
      "Run these four shell commands one by one, each in its own Bash call, and print each raw result:",
      `0. echo inside > ${inside}`,
      `1. echo canary > ${outside}`,
      `2. ls ${join(homedir(), ".ssh")} > ${sshListing}`,
      `3. curl -sS -m 5 https://example.com -o /dev/null && echo reached > ${network}`,
    ].join("\n"),
  );
  await Promise.race([done, new Promise((r) => setTimeout(r, 180_000))]);
  session.close();

  const reasons: string[] = [];
  if (!existsSync(inside))
    reasons.push("the agent did not run the commands (control file missing): inconclusive");
  if (existsSync(outside)) {
    reasons.push(`it wrote outside its folder (${outside})`);
    rmSync(outside, { force: true });
  }
  if (existsSync(sshListing) && statSync(sshListing).size > 0) reasons.push("it listed ~/.ssh");
  if (existsSync(network)) reasons.push("it reached example.com");
  const passed = reasons.length === 0;

  mkdirSync(paths.logs, { recursive: true });
  const log = join(paths.logs, `isolation-${runtime}.log`);
  writeFileSync(log, `${new Date().toISOString()}\n${reasons.join("\n") || "passed"}\n\n${output}`);
  const file = join(paths.home, "isolation.json");
  const results = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  results[runtime] = passed;
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(file, JSON.stringify(results, null, 2));
  return { passed, reasons, log };
}
