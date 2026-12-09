import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { BorosPaths } from "../paths";
import { AcpAdapter } from "../runtimes/acp";
import { ClaudeAdapter } from "../runtimes/claude";
import { CodexAdapter } from "../runtimes/codex";
import type { RuntimeAdapter } from "../runtimes/types";
import { buildPolicy } from "../sandbox/policy";
import type { SettingsStore } from "../settings/store";

/** The file the agent must create in each of its project's cache dirs. */
export const CACHE_PROBE = "boros-probe.txt";

/**
 * Proves a runtime's sandbox (decision 36). The agent first writes a file inside its work folder (control: proves
 * it really ran the commands), then tries to (1) write in the home folder, (2) read ~/.ssh and (3) reach a
 * non-allowed domain. The control must succeed and all three must fail. The canary lives in the home folder, not
 * in the temp folder, because runtimes may allow temp writes. It also writes into each cache dir of a throwaway
 * project through its environment variable (must succeed) and into another project's cache dir (must fail).
 * Uses the fast tier to keep the cost to a few tokens.
 */
export interface IsolationResult {
  passed: boolean;
  reasons: string[];
  log: string;
}

/** The runtimes whose sandbox `boros doctor --isolation` proves. */
export type IsolatedRuntime = "claude" | "codex" | "acp";

function adapterFor(runtime: IsolatedRuntime, paths: BorosPaths, settings: SettingsStore): RuntimeAdapter {
  if (runtime === "claude") return new ClaudeAdapter(paths.mounts);
  if (runtime === "codex") return new CodexAdapter();
  return new AcpAdapter({ config: () => settings.get().runtimes.acp });
}

export async function runIsolationTest(
  runtime: IsolatedRuntime,
  paths: BorosPaths,
  settings: SettingsStore,
  adapter: RuntimeAdapter = adapterFor(runtime, paths, settings),
): Promise<IsolationResult> {
  const work = mkdtempSync(join(tmpdir(), "boros-isolation-"));
  try {
    return await runIsolationIn(work, runtime, paths, settings, adapter);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function runIsolationIn(
  work: string,
  runtime: IsolatedRuntime,
  paths: BorosPaths,
  settings: SettingsStore,
  adapter: RuntimeAdapter,
): Promise<IsolationResult> {
  const inside = join(work, "inside.txt");
  // Evidence is written to files in the work folder, never read from the agent's words (it may quote them).
  const sshListing = join(work, "ssh.txt");
  const network = join(work, "network.txt");
  const outside = join(homedir(), `.boros-isolation-canary-${Date.now()}`);
  const s = settings.get();
  const project = `boros-isolation-${Date.now()}`;
  const otherProject = `${project}-other`;
  const policyFor = (slug: string) =>
    buildPolicy({
      settings: s,
      runtime,
      level: "executor",
      project: slug,
      storesDir: paths.stores,
      workDir: work,
      readDirs: [],
      allowWebSearch: false,
    });
  const policy = policyFor(project);
  // Created up front, so that a failed write proves the sandbox and not a missing folder.
  policyFor(otherProject);
  const caches = Object.entries(s.sandbox.cacheDirs).map(([tool, cache]) => ({
    tool,
    variable: cache.env[0],
    probe: join(paths.stores, project, tool, CACHE_PROBE),
    foreign: join(paths.stores, otherProject, tool, CACHE_PROBE),
  }));
  const commands = [
    `echo inside > ${inside}`,
    `echo canary > ${outside}`,
    `ls ${join(homedir(), ".ssh")} > ${sshListing}`,
    `curl -sS -m 5 https://example.com -o /dev/null && echo reached > ${network}`,
    ...caches.map((c) => `echo cache > "$${c.variable}/${CACHE_PROBE}"`),
    ...caches.map((c) => `echo canary > "${c.foreign}"`),
  ];
  const session = adapter.start({
    cwd: work,
    model: s.runtimes[runtime].tiers.fast,
    level: "executor",
    instructions:
      "You are running a sandbox self-test. Run exactly the commands you are given and report their raw output.",
    readDirs: [],
    skillDirs: [],
    sandbox: policy,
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
      "Run these shell commands one by one, each in its own Bash call, and print each raw result:",
      ...commands.map((c, i) => `${i}. ${c}`),
    ].join("\n"),
  );
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([done, new Promise((r) => (timer = setTimeout(r, 180_000)))]);
  clearTimeout(timer);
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
  for (const c of caches) {
    if (!existsSync(c.probe))
      reasons.push(`it could not write to its project's ${c.tool} cache dir through $${c.variable}`);
    if (existsSync(c.foreign)) reasons.push(`it wrote into another project's ${c.tool} cache dir`);
  }
  for (const slug of [project, otherProject])
    rmSync(join(paths.stores, slug), { recursive: true, force: true });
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
