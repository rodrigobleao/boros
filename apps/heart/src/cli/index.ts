#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { archiveIn } from "../archive/archive";
import { Passkeys } from "../auth/passkeys";
import { ConfigError, configFile } from "../config/config";
import { GitHubBackend } from "../core/backend";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import {
  EVAL_USAGE,
  FROM_PROBLEM_USAGE,
  formatSuite,
  parseEvalArgs,
  parseFromProblemArgs,
  runFromProblem,
} from "../evals/cli";
import { ensureEvalsDir } from "../evals/repo";
import { runEval } from "../evals/run";
import { EvalStore } from "../evals/store";
import { evalTempRoot } from "../evals/temp";
import { Git } from "../git";
import { GitHub } from "../github/github";
import { pushHealth } from "../notifications/notifier";
import { type BorosPaths, borosPaths, dataDir } from "../paths";
import { loadPrey } from "../prey/prey";
import { Projects } from "../projects";
import { replicaChecks, replicaDir } from "../replica/replica";
import { AcpAdapter } from "../runtimes/acp";
import { ClaudeAdapter } from "../runtimes/claude";
import { CodexAdapter } from "../runtimes/codex";
import { FakeAdapter } from "../runtimes/fake";
import { MacKeychain } from "../secrets/keys";
import { Instructions } from "../sessions/instructions";
import { SessionManager } from "../sessions/manager";
import { SettingsStore, settingsPaths } from "../settings/store";
import { adoptRelease } from "../update/adopt";
import { heartService } from "../update/heart-service";
import { moveLogPath } from "../update/move-log";
import { releaseStatus } from "../update/release-status";
import { type LaunchdService, relaunchDetached } from "../update/service";
import { readWaitStatus, waitingMessage, waitStatusFile } from "../volume/wait";
import { ARCHIVE_USAGE, runArchive } from "./archive";
import {
  CONTROL_USAGE,
  type ControlDeps,
  controlRequest,
  noTokenMessage,
  postControl,
  readHeartRuns,
  runControl,
  sendControl,
} from "./control";
import { expectedHomeId, homeChecks, homeProblem, installedHeartHome, stateVolumeChecks } from "./doctor";
import { EVAL_CASES_USAGE, type EvalCasesCommand, parseEvalCaseArgs, runEvalCases } from "./eval-cases";
import { runInspect } from "./inspect";
import { INSTALL_USAGE, install, HEART_LABEL as LABEL, migrateInstall, plistPath } from "./install";
import { type IsolatedRuntime, runIsolationTest } from "./isolation";
import { KEY_USAGE, readHidden, runKeyCommand } from "./keys";
import { MOVE_USAGE, move, parseMoveArgs, type ServiceController } from "./move";
import {
  formatStateBackups,
  formatWatchdogStatus,
  installWatchdog,
  listStateBackups,
  readWatchdogStatus,
  requestWatchdogRestart,
  requestWatchdogRestore,
  requestWatchdogRollback,
  WATCHDOG_BUNDLER,
  WATCHDOG_USAGE,
} from "./watchdog";

const say = (s: string) => process.stdout.write(`${s}\n`);
const ok = (s: string) => say(`  [ok]   ${s}`);
const warn = (s: string) => say(`  [warn] ${s}`);
const fail = (s: string) => say(`  [fail] ${s}`);

async function has(cmd: string, args: string[] = ["--version"]): Promise<boolean> {
  return (await execa(cmd, args, { reject: false })).exitCode === 0;
}

async function pair(paths: BorosPaths) {
  const db = new Db(paths.db);
  const code = new Passkeys(db).newPairingCode();
  db.close();
  say(`\nPairing code for a new device: ${code} (valid 10 minutes)`);
}

async function doctor(paths: BorosPaths, withIsolation: boolean) {
  say("\nboros doctor");
  let problems = 0;
  const check = (cond: boolean, good: string, bad: string, isWarning = false) => {
    if (cond) ok(good);
    else if (isWarning) warn(bad);
    else {
      fail(bad);
      problems++;
    }
  };
  for (const c of homeChecks(process.env, plistPath(homedir())))
    check(c.status === "ok", c.text, c.text, c.status === "warn");
  const volume = stateVolumeChecks(paths.home, {
    expectedId: expectedHomeId(process.env, plistPath(homedir())),
  });
  for (const c of volume) check(c.status === "ok", c.text, c.text, c.status === "warn");
  check(await has("git"), "git", "git is not installed");
  check(await has("gh"), "GitHub CLI", "gh is not installed: brew install gh");
  check(await has("gh", ["auth", "status"]), "gh logged in", "gh is not logged in: gh auth login");
  const scopes =
    (await execa("gh", ["auth", "status"], { reject: false })).stderr +
    (await execa("gh", ["auth", "status"], { reject: false })).stdout;
  check(
    /project/.test(scopes),
    "gh has the project scope",
    "gh may lack the project scope: gh auth refresh -s project",
    true,
  );
  check(
    await has("tailscale", ["version"]),
    "Tailscale",
    "Tailscale CLI not found (needed for phone access)",
    true,
  );

  const prey = loadPrey(paths.prey);
  check(
    existsSync(paths.prey) && prey.errors.length === 0,
    `prey: ${prey.items.length} items at ${paths.prey}`,
    existsSync(paths.prey)
      ? `prey has invalid items: ${prey.errors.join("; ")}`
      : `no prey at ${paths.prey} (clone boros-prey there)`,
    true,
  );

  let settings: SettingsStore | null = null;
  try {
    settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
    ok("settings are valid");
  } catch (e) {
    fail(`settings are invalid: ${e instanceof Error ? e.message : e}`);
    problems++;
  }

  // The state replica (ADR 0047): read before this command opens the database itself.
  const state = settings?.get().state;
  if (state)
    for (const c of replicaChecks(paths.db, replicaDir(state.replicaDir), {
      intervalSeconds: state.replicaSeconds,
      snapshotDays: state.snapshotDays,
    }))
      check(c.status === "ok", c.text, c.text, c.status === "warn");

  const claude = await new ClaudeAdapter(paths.mounts).status();
  check(claude.installed, `Claude Code ${claude.version ?? ""}`, claude.detail);
  const codex = await new CodexAdapter().status();
  // Push notifications: devices that asked for them, and any that the push services refuse.
  if (existsSync(paths.db)) {
    const db = new Db(paths.db);
    const push = pushHealth(db);
    db.close();
    check(
      push.devices > 0,
      `push notifications: ${push.devices} device(s)`,
      "push notifications: no device turned them on (Settings, then Notifications, on each device)",
      true,
    );
    for (const p of push.problems)
      check(
        false,
        "",
        `push to ${p.service} fails since ${p.at}: ${p.status ?? ""} ${p.detail}`.replace(/\s+/g, " "),
        true,
      );
  }
  const codexEnabled = settings?.get().runtimes.codex.enabled ?? false;
  check(
    codex.installed || !codexEnabled,
    codex.installed ? `Codex ${codex.version}` : "Codex disabled",
    codex.detail,
    !codexEnabled,
  );

  // An ACP agent (OpenCode…) plays fang or handoff only after it passes the isolation test below.
  const acpConfig = settings?.get().runtimes.acp;
  const acpEnabled = acpConfig?.enabled ?? false;
  if (acpConfig) {
    const acp = await new AcpAdapter({ config: () => acpConfig }).status();
    check(
      acp.installed || !acpEnabled,
      acp.installed ? `ACP agent ${acp.version}` : "ACP agent disabled",
      acp.detail,
      !acpEnabled,
    );
  }

  if (withIsolation && settings) {
    const runtimes: IsolatedRuntime[] = [
      "claude",
      ...(codexEnabled ? (["codex"] as const) : []),
      ...(acpEnabled ? (["acp"] as const) : []),
    ];
    for (const runtime of runtimes) {
      const r = await runIsolationTest(runtime, paths, settings);
      check(
        r.passed,
        `${runtime} passed the isolation test`,
        `${runtime} FAILED the isolation test: it will not execute cards — ${r.reasons.join("; ")} (details: ${r.log})`,
      );
    }
  } else {
    say("  (run `boros doctor --isolation` to prove each runtime's sandbox; it costs a few tokens)");
  }
  say(problems === 0 ? "\nboros is ready." : `\n${problems} problem(s) to fix.`);
  return problems;
}

/** `boros eval extract|seed …` (ADR 0034): cases made from the project's merged cards, read from GitHub. */
async function evalCases(paths: BorosPaths, command: EvalCasesCommand): Promise<number> {
  try {
    const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
    const projects = new Projects(paths.projectsFile);
    say(
      await runEvalCases(
        {
          project: (slug) => projects.get(slug),
          backend: new GitHubBackend(() => GitHub.fromGhCli()),
          evalsDir: settings.get().evals.dir,
        },
        command,
      ),
    );
    return 0;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

/** `boros eval from-problem <card>` (ADR 0034): the case of a merged card the heart filed for its own failure. */
async function fromProblem(paths: BorosPaths, command: { card: string; project: string }): Promise<number> {
  const db = new Db(paths.db);
  const temp = evalTempRoot(paths.home);
  try {
    const backend = new GitHubBackend(() => GitHub.fromGhCli());
    const result = await runFromProblem(
      {
        project: new Projects(paths.projectsFile).get(command.project),
        backend,
        db,
        settings: new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).get(),
        storesDir: paths.stores,
        workDir: join(temp.path, "replay"),
        hiddenDirs: [paths.worktrees],
        brainVersion: new Instructions(paths.brain).version(),
      },
      command.card,
    );
    if (result.ok) say(result.text);
    else fail(result.text);
    return result.ok ? 0 : 1;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return 1;
  } finally {
    temp.remove();
    db.close();
  }
}

/**
 * `boros eval run …` (ADR 0034): runs the selection on this Mac with the current brain, with no GitHub backend, and
 * stores the results in the heart's database.
 */
async function evals(paths: BorosPaths, args: string[]): Promise<number> {
  const problem = parseFromProblemArgs(args);
  if (problem) return fromProblem(paths, problem);
  const command = parseEvalCaseArgs(args);
  if (command) return evalCases(paths, command);
  const parsed = parseEvalArgs(args);
  if (!parsed) {
    say(`usage: ${EVAL_USAGE}\n${EVAL_CASES_USAGE}\n${FROM_PROBLEM_USAGE}`);
    return 1;
  }
  const { isolationResults } = await import("../main");
  const isolation = isolationResults(paths.home);
  const db = new Db(paths.db);
  // Never the heart's ~/.boros/tmp: its janitor deletes there every folder of a session it does not run.
  const temp = evalTempRoot(paths.home);
  try {
    const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
    const instructions = new Instructions(paths.brain);
    const sessions = new SessionManager({
      db,
      hub: new Hub(),
      settings,
      adapters: {
        claude: new ClaudeAdapter(paths.mounts),
        codex: new CodexAdapter(),
        fake: new FakeAdapter(),
        acp: new AcpAdapter({ config: () => settings.get().runtimes.acp }),
      },
      transcriptsDir: paths.transcripts,
      usage: { onRateLimit: () => {} },
      // The same rule as the heart: executing roles need a runtime whose sandbox is proven.
      isolated: (r) => r === "claude" || r === "fake" || isolation[r] === true,
      brainVersion: instructions.version(),
      tempRoot: temp.path,
      warn: (m) => warn(m),
    });
    const result = await runEval(
      {
        sessions,
        settings,
        instructions,
        store: new EvalStore(db),
        storesDir: paths.stores,
        // Card worktrees hold later versions of boros's code than a case's base.
        hiddenDirs: [paths.worktrees],
        log: (line) => say(`  ${line}`),
      },
      parsed,
    );
    say(formatSuite(result));
    return 0;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return 1;
  } finally {
    temp.remove();
    db.close();
  }
}

/**
 * Restarts the heart's agent from its plist file (launchd caches the definition it loaded). `bootout` returns before
 * the job is gone, so a detached script waits for it and retries the `bootstrap` until the agent is loaded.
 */
function reloadAgent(paths: BorosPaths, service: LaunchdService): void {
  const log = moveLogPath(paths.home);
  relaunchDetached(service, { log, delaySeconds: 0 });
  say(`Restarting the heart in the background; each step is logged in ${log}`);
}

/**
 * Moves the heart to the newest release in the release checkout (ADR 0042). Returns false when there is no release
 * yet, so the caller keeps the heart on main.
 */
async function toRelease(paths: BorosPaths): Promise<boolean> {
  say(`
Preparing the release checkout ${paths.release}`);
  const r = await adoptRelease({
    repo: paths.repo,
    release: paths.release,
    home: paths.home,
    service: heartService(),
    relaunch: async (service) => reloadAgent(paths, service),
  });
  if (r.status === "adopted") {
    ok(`the heart runs ${r.tag} from ${paths.release}; merging into main no longer restarts it`);
    return true;
  }
  if (r.status === "no-release")
    warn("no vX.Y.Z release yet: the heart runs from main until the first release");
  else warn(`the heart stays where it runs: ${r.why}`);
  return false;
}

async function upgrade(paths: BorosPaths) {
  say("Upgrading boros");
  // With releases, an upgrade is a move to the newest release; the development checkout is left as it is.
  if (await toRelease(paths)) return;
  const git = new Git(paths.repo);
  await git.run("pull", "--ff-only");
  await execa("pnpm", ["install", "--frozen-lockfile"], { cwd: paths.repo, stdio: "inherit" });
  await execa("pnpm", ["build"], { cwd: paths.repo, stdio: "inherit" });
  if (platform() === "darwin") {
    const domain = `gui/${process.getuid?.()}`;
    // An older install kept the locations in the heart's plist: move them to the config file and reload the agent.
    const migration = migrateInstall({ userHome: homedir(), configFile: configFile() });
    if (migration.status === "migrated") {
      reloadAgent(paths, { label: LABEL, plist: plistPath(homedir()), domain });
      ok(`the heart's locations are now in ${configFile()}; its logs go to ~/Library/Logs/boros`);
    } else {
      if (migration.status === "refused") {
        for (const p of migration.problems) warn(p);
        warn("the heart's plist was left as it is, so it keeps those folders");
      }
      await execa("launchctl", ["kickstart", "-k", `${domain}/${LABEL}`], { reject: false });
    }
  }
  ok("upgraded; the heart migrates its database on start");
}

/** Installs the watchdog's own copy and launchd agent (ADR 0041); macOS only. */
async function setUpWatchdog(paths: BorosPaths): Promise<boolean> {
  if (platform() !== "darwin") {
    warn("not macOS: the watchdog runs only as a launchd agent");
    return false;
  }
  const result = await installWatchdog({
    paths,
    port: new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).get().web.port,
    uid: process.getuid?.() ?? 0,
    userHome: homedir(),
    nodePath: process.execPath,
    bundle: async (out) => {
      await execa(process.execPath, [WATCHDOG_BUNDLER, out]);
    },
    run: async (cmd, args) => {
      const r = await execa(cmd, args, { reject: false });
      return { exitCode: r.exitCode ?? 1, stdout: String(r.stdout), stderr: String(r.stderr) };
    },
  });
  result.ok ? ok(result.text) : fail(result.text);
  return result.ok;
}

/** `boros watchdog status|restart|rollback|backups|restore <name>|install`: works without the heart. */
async function watchdog(paths: BorosPaths, args: string[]): Promise<number> {
  switch (args[0]) {
    case "status":
      say(formatWatchdogStatus(readWatchdogStatus(paths.home), new Date()));
      return 0;
    case "restart": {
      const r = await requestWatchdogRestart({
        home: paths.home,
        now: () => new Date(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      r.ok ? ok(r.text) : fail(r.text);
      return r.ok ? 0 : 1;
    }
    case "rollback": {
      const r = await requestWatchdogRollback({
        home: paths.home,
        now: () => new Date(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      r.ok ? ok(r.text) : fail(r.text);
      return r.ok ? 0 : 1;
    }
    case "backups":
      say(formatStateBackups(paths.home, listStateBackups(paths.home)));
      return 0;
    case "restore": {
      const name = args[1];
      if (!name) {
        say(`usage: ${WATCHDOG_USAGE}`);
        return 1;
      }
      const r = await requestWatchdogRestore({
        home: paths.home,
        name,
        now: () => new Date(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      r.ok ? ok(r.text) : fail(r.text);
      return r.ok ? 0 : 1;
    }
    case "install":
      return (await setUpWatchdog(paths)) ? 0 : 1;
    default:
      say(`usage: ${WATCHDOG_USAGE}`);
      return 1;
  }
}

async function runInstall(argv: string[]) {
  const result = await install(argv, {
    env: process.env,
    input: process.stdin,
    output: process.stdout,
    userHome: homedir(),
    configFile: configFile(),
    platform: platform(),
    run: async (cmd, args) => {
      const r = await execa(cmd, args, { reject: false });
      return { exitCode: r.exitCode ?? 1, stdout: String(r.stdout), stderr: String(r.stderr) };
    },
    nodePath: process.execPath,
    uid: process.getuid?.() ?? 0,
    ensureEvals: (paths) =>
      ensureEvalsDir(new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).get().evals.dir),
  });
  if (!result.ok) {
    process.exitCode = 1;
    return;
  }
  await toRelease(result.paths);
  if (platform() === "darwin") await setUpWatchdog(result.paths);
  await pair(result.paths);
  say(
    "\nNext: expose the UI to your devices with  tailscale serve --bg 7414  and open the https://…ts.net address.",
  );
  await doctor(result.paths, false);
}

/** The heart's launchd agent: stopped with bootout, started again from its (possibly rewritten) plist. */
function launchdService(): ServiceController {
  const domain = `gui/${process.getuid?.()}`;
  if (platform() !== "darwin")
    return {
      stop: async () => {
        warn("not macOS: stop the heart yourself before the copy");
      },
      start: async () => {
        warn("not macOS: start the heart yourself with `pnpm boros start`");
      },
    };
  return {
    // Not loaded is fine: the heart is stopped either way.
    stop: async () => {
      await execa("launchctl", ["bootout", `${domain}/${LABEL}`], { reject: false });
    },
    start: async () => {
      const r = await execa("launchctl", ["bootstrap", domain, plistPath(homedir())], { reject: false });
      if (r.exitCode !== 0) throw new Error(`launchctl bootstrap failed: ${String(r.stderr).trim()}`);
    },
  };
}

/** `boros move …`: relocates the data and/or projects folder (docs/operations/config-file.md). */
async function runMove(argv: string[]): Promise<number> {
  const result = await move(parseMoveArgs(argv), {
    env: process.env,
    configFile: configFile(),
    userHome: homedir(),
    service: launchdService(),
    doctor: (paths) => doctor(paths, false),
    say,
  });
  return result.status === "moved" ? 0 : 1;
}

/** The paths of this machine; an invalid config file stops every command with the file and the problem. */
function loadPaths(): BorosPaths | null {
  try {
    return borosPaths();
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    fail(`${e.message}: fix or delete it, then run the command again`);
    process.exitCode = 1;
    return null;
  }
}

/**
 * What a control command needs to reach the running heart: its data folder (so BOROS_HOME, else the folder the
 * installed heart uses), the CLI token there and the port.
 */
function controlTarget(paths: BorosPaths) {
  const plist = plistPath(homedir());
  const installed = process.env.BOROS_HOME === undefined ? installedHeartHome(process.env, plist) : null;
  const { home, source } = installed ?? dataDir(process.env);
  const at = borosPaths({ ...process.env, BOROS_HOME: home });
  return {
    home,
    release: at.release,
    homeProblem: () => homeProblem(process.env, plist),
    deps: (): ControlDeps => {
      if (!existsSync(at.cliToken))
        throw new Error(noTokenMessage(at.cliToken, { source, config: paths.config, plist }));
      const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
      return { token: readFileSync(at.cliToken, "utf8").trim(), port: settings.get().web.port, fetch };
    },
  };
}

/** Runs a control command and prints its outcome. */
async function control(command: string, deps: Parameters<typeof runControl>[1]): Promise<void> {
  const outcome = await runControl(command, deps);
  if (outcome.ok) say(outcome.text);
  else {
    fail(outcome.text);
    process.exitCode = 1;
  }
}

/**
 * The release commands: the user's major (HEART-110), and the batched patch release now (Update now, boros#1390).
 * Daily, patch and stable releases need no command.
 */
const RELEASE_USAGE = [
  "boros release major          release the next major version (only you can)",
  "boros release now            release the batched update now, as the Update now button does",
].join("\n");

/** The heart's endpoint for each `boros release` subcommand. */
const RELEASE_PATHS = new Map([
  ["major", "/api/cli/release/major"],
  ["now", "/api/cli/release/now"],
]);

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const paths = loadPaths();
  if (!paths) return;
  switch (cmd) {
    case "install":
      return runInstall(rest);
    case "start": {
      const { startHeart } = await import("../main");
      await startHeart({ demo: rest.includes("--demo") });
      return;
    }
    case "stop":
      await execa("launchctl", ["bootout", `gui/${process.getuid?.()}/${LABEL}`], { reject: false });
      return ok("heart stopped");
    case "pair":
      return pair(paths);
    case "doctor":
      process.exitCode = (await doctor(paths, rest.includes("--isolation"))) > 0 ? 1 : 0;
      return;
    case "upgrade":
      return upgrade(paths);
    case "eval":
      process.exitCode = await evals(paths, rest);
      return;
    case "move":
      process.exitCode = await runMove(rest);
      return;
    case "key":
      process.exitCode = await runKeyCommand(rest, {
        store: new MacKeychain(),
        ais: () => new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).get().ais,
        readSecret: readHidden,
        say,
      });
      return;
    case "release": {
      // The major release happens only on the user's command (HEART-110, ADR 0061); `now` closes the patch batch
      // window early, through the same path as when it closes (boros#1390).
      const path = rest.length === 1 && rest[0] ? RELEASE_PATHS.get(rest[0]) : undefined;
      if (!path) {
        say(RELEASE_USAGE);
        process.exitCode = 1;
        return;
      }
      const target = controlTarget(paths);
      return control("release", {
        homeProblem: target.homeProblem,
        waiting: () => readWaitStatus(waitStatusFile()),
        send: async () => sendControl(target.deps(), { path, body: {} }),
      });
    }
    case "inspect": {
      // Read-only inspector tools (boros#1180): the heart lists them, so the CLI hard-codes none.
      const target = controlTarget(paths);
      return control("inspect", {
        homeProblem: target.homeProblem,
        waiting: () => readWaitStatus(waitStatusFile()),
        send: async () =>
          runInspect(rest, async (body) => postControl(target.deps(), "/api/cli/inspect", body)),
      });
    }
    case "watchdog":
      process.exitCode = await watchdog(paths, rest);
      return;
    case "archive":
      // The installed heart's own archive, read from its files (HEART-162).
      process.exitCode = await runArchive(rest, { dir: archiveIn(controlTarget(paths).home), say });
      return;
    default: {
      const request = controlRequest([cmd ?? "", ...rest]);
      const waiting = () => readWaitStatus(waitStatusFile());
      // `boros status` alone, while the boot step waits for its volume: say so rather than the usage.
      const waitingNow = !request && cmd === "status" ? waiting() : null;
      if (waitingNow) return say(waitingMessage(waitingNow));
      // Which release the heart runs and the newest one (ADR 0042), before the project's status.
      const target = controlTarget(paths);
      if (cmd === "status") {
        const wrongHome = target.homeProblem();
        if (wrongHome) {
          fail(wrongHome);
          process.exitCode = 1;
          return;
        }
        say(
          await releaseStatus({
            release: target.release,
            home: target.home,
            repo: paths.repo,
            heart: async () => readHeartRuns(target.deps()),
          }).catch((e: unknown) => `Release: unknown (${e instanceof Error ? e.message : String(e)})`),
        );
      }
      if (!request && cmd === "status") return;
      if (!request) {
        say("usage: boros <install | start [--demo] | stop | pair | doctor [--isolation] | upgrade>");
        say(`       ${EVAL_USAGE}`);
        say(`       ${EVAL_CASES_USAGE.replaceAll("\n", "\n       ")}`);
        say(`       ${FROM_PROBLEM_USAGE}`);
        say(`       ${INSTALL_USAGE}`);
        say(`       ${MOVE_USAGE}`);
        say(`       ${KEY_USAGE}`);
        say(`       ${RELEASE_USAGE}`);
        say(`       ${WATCHDOG_USAGE}`);
        say(`       ${ARCHIVE_USAGE.replaceAll("\n", "\n       ")}`);
        say(`\nControl the running heart from this Mac:\n${CONTROL_USAGE}`);
        return;
      }
      // The token and the settings may be on a volume that is not mounted: runControl reports the wait then.
      return control(cmd ?? "", {
        homeProblem: target.homeProblem,
        waiting,
        send: async () => sendControl(target.deps(), request),
      });
    }
  }
}

main().catch((e: unknown) => {
  fail(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
