#!/usr/bin/env node
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { Passkeys } from "../auth/passkeys";
import { GitHubBackend } from "../core/backend";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { EVAL_USAGE, formatSuite, parseEvalArgs } from "../evals/cli";
import { ensureEvalsDir } from "../evals/repo";
import { runEval } from "../evals/run";
import { EvalStore } from "../evals/store";
import { evalTempRoot } from "../evals/temp";
import { Git } from "../git";
import { GitHub } from "../github/github";
import { pushHealth } from "../notifications/notifier";
import { borosPaths } from "../paths";
import { loadPrey } from "../prey/prey";
import { BOROS_SLUG, PREY_SLUG, Projects } from "../projects";
import { replicaChecks, replicaDir } from "../replica/replica";
import { AcpAdapter } from "../runtimes/acp";
import { ClaudeAdapter } from "../runtimes/claude";
import { CodexAdapter } from "../runtimes/codex";
import { FakeAdapter } from "../runtimes/fake";
import { Instructions } from "../sessions/instructions";
import { SessionManager } from "../sessions/manager";
import { SettingsStore, settingsPaths } from "../settings/store";
import { ensureIdentity, isMountPoint, resolveHome, volumeOf } from "../volume/home";
import { CONTROL_USAGE, controlRequest, sendControl } from "./control";
import { expectedHomeId, stateVolumeChecks } from "./doctor";
import { EVAL_CASES_USAGE, type EvalCasesCommand, parseEvalCaseArgs, runEvalCases } from "./eval-cases";
import {
  heartPlist,
  imageForMount,
  HEART_LABEL as LABEL,
  MOUNT_SCRIPT,
  PASSED_ENV,
  VOLUME_LABEL,
  volumePlist,
} from "./install";
import { type IsolatedRuntime, runIsolationTest } from "./isolation";

const paths = borosPaths();
const say = (s: string) => process.stdout.write(`${s}\n`);
const ok = (s: string) => say(`  [ok]   ${s}`);
const warn = (s: string) => say(`  [warn] ${s}`);
const fail = (s: string) => say(`  [fail] ${s}`);

async function has(cmd: string, args: string[] = ["--version"]): Promise<boolean> {
  return (await execa(cmd, args, { reject: false })).exitCode === 0;
}

function plistPath(label = LABEL) {
  return join(homedir(), "Library/LaunchAgents", `${label}.plist`);
}

async function install() {
  say("Installing boros");
  // Never create the state folder where an unmounted volume should be: it would hide the real state.
  const realHome = resolveHome(paths.home);
  const volume = volumeOf(realHome);
  if (volume && !isMountPoint(volume)) {
    fail(`the volume ${volume} that holds ${realHome} is not mounted: mount it, then run install again`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(paths.home, { recursive: true });
  for (const d of [
    paths.transcripts,
    paths.mounts,
    paths.worktrees,
    paths.references,
    paths.logs,
    paths.stores,
    paths.status,
  ])
    mkdirSync(d, { recursive: true });
  const identity = ensureIdentity(paths.home);
  ok(`state folder ${realHome} (identity ${identity.id})`);

  // boros-settings: a private repo with your settings and project registry (decision 50).
  mkdirSync(paths.settingsRepo, { recursive: true });
  const sgit = new Git(paths.settingsRepo);
  if (!existsSync(join(paths.settingsRepo, ".git"))) {
    await sgit.run("init", "-q", "-b", "main");
    writeFileSync(
      join(paths.settingsRepo, "README.md"),
      "# boros-settings\n\nYour boros settings and project registry. Committed automatically by boros.\n",
    );
    await sgit.commitAll("chore: init boros-settings");
    if (await has("gh", ["auth", "status"])) {
      const r = await execa(
        "gh",
        ["repo", "create", "boros-settings", "--private", "--source", paths.settingsRepo, "--push"],
        { reject: false },
      );
      r.exitCode === 0
        ? ok("created private GitHub repo boros-settings")
        : warn(`could not create boros-settings on GitHub: ${r.stderr.trim()}`);
    } else warn("gh is not logged in: boros-settings stays local until you run `gh auth login` and push it");
  }
  ok(`settings repo ${paths.settingsRepo}`);

  // The eval suite (ADR 0034): a private repository no agent session can read or write.
  const evalsDir = await ensureEvalsDir(
    new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).get().evals.dir,
  );
  ok(`eval suite ${evalsDir}`);

  // The heart clones private repositories (new projects, reference implementations) over HTTPS with gh's token.
  if (await has("gh", ["auth", "status"])) {
    (await execa("gh", ["auth", "setup-git"], { reject: false })).exitCode === 0
      ? ok("git uses your GitHub login for HTTPS")
      : warn("could not run `gh auth setup-git`: cloning private repositories may fail");
  }

  // The prey lives in its own repository (boros-prey), next to your projects.
  if (!existsSync(paths.prey)) {
    const r = await execa("gh", ["repo", "clone", "boros-prey", paths.prey], { reject: false });
    r.exitCode === 0
      ? ok(`cloned your boros-prey into ${paths.prey}`)
      : warn(`no prey at ${paths.prey}: push the boros-prey repository to GitHub, then run install again`);
  }

  // Register boros and its prey as projects: they evolve through cards like any other.
  const projects = new Projects(paths.projectsFile);
  const github = async (dir: string, fallback: string) => {
    const remote = await new Git(dir).tryRun("remote", "get-url", "origin");
    return remote.ok ? (remote.out.match(/github\.com[:/](.+?)(\.git)?$/)?.[1] ?? fallback) : fallback;
  };
  if (!projects.list().some((p) => p.slug === BOROS_SLUG)) {
    projects.upsert({
      slug: BOROS_SLUG,
      name: "boros",
      repos: [{ name: "boros", path: paths.repo, github: await github(paths.repo, "me/boros") }],
    });
    ok("registered the boros project");
  }
  if (existsSync(paths.prey) && !projects.list().some((p) => p.slug === PREY_SLUG)) {
    projects.upsert({
      slug: PREY_SLUG,
      name: "boros prey",
      repos: [
        {
          name: "boros-prey",
          path: paths.prey,
          github: await github(paths.prey, "me/boros-prey"),
        },
      ],
    });
    ok("registered the prey project");
  }

  if (platform() === "darwin") {
    const node = process.execPath;
    const tsx = join(paths.repo, "apps/heart/node_modules/.bin/tsx");
    const agents = join(homedir(), "Library/LaunchAgents");
    mkdirSync(agents, { recursive: true });
    const env: Record<string, string> = {
      PATH: `${process.env.PATH}:${join(node, "..")}`,
      NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
    };
    for (const key of PASSED_ENV) {
      const value = process.env[key];
      if (value) env[key] = value;
    }
    writeFileSync(
      plistPath(),
      heartPlist({
        program: [tsx, join(paths.repo, "apps/heart/src/main.ts")],
        repo: paths.repo,
        stateDir: realHome,
        homeId: identity.id,
        logs: paths.logs,
        env,
      }),
    );
    const domain = `gui/${process.getuid?.()}`;
    await execa("launchctl", ["bootout", `${domain}/${LABEL}`], { reject: false });
    await execa("launchctl", ["bootstrap", domain, plistPath()], { reject: false });
    ok("heart installed as a launchd service (starts at login and when its state folder appears)");

    if (volume) {
      // The repository may live on the volume too: the agent's script and log stay outside it.
      const info = await execa("hdiutil", ["info"], { reject: false });
      const image = process.env.BOROS_VOLUME_IMAGE ?? imageForMount(info.stdout, volume);
      const support = join(homedir(), "Library/Application Support/boros");
      const script = join(support, "mount-volume.sh");
      mkdirSync(support, { recursive: true });
      copyFileSync(MOUNT_SCRIPT, script);
      chmodSync(script, 0o755);
      writeFileSync(
        plistPath(VOLUME_LABEL),
        volumePlist({ script, mount: volume, image, logs: join(homedir(), "Library/Logs") }),
      );
      await execa("launchctl", ["bootout", `${domain}/${VOLUME_LABEL}`], { reject: false });
      await execa("launchctl", ["bootstrap", domain, plistPath(VOLUME_LABEL)], { reject: false });
      image
        ? ok(`volume agent mounts ${image} at ${volume} (at login and whenever a disk appears)`)
        : warn(`no disk image found for ${volume}: the volume agent mounts it by name with diskutil`);
    }
  } else {
    warn("not macOS: start the heart yourself with `pnpm boros start`");
  }

  await pair();
  say(
    "\nNext: expose the UI to your devices with  tailscale serve --bg 7414  and open the https://…ts.net address.",
  );
  await doctor(false);
}

async function pair() {
  const db = new Db(paths.db);
  const code = new Passkeys(db).newPairingCode();
  db.close();
  say(`\nPairing code for a new device: ${code} (valid 10 minutes)`);
}

async function doctor(withIsolation: boolean) {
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
  const volume = stateVolumeChecks(paths.home, { expectedId: expectedHomeId(process.env, plistPath()) });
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
async function evalCases(command: EvalCasesCommand): Promise<number> {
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

/**
 * `boros eval run …` (ADR 0034): runs the selection on this Mac with the current brain, with no GitHub backend, and
 * stores the results in the heart's database.
 */
async function evals(args: string[]): Promise<number> {
  const command = parseEvalCaseArgs(args);
  if (command) return evalCases(command);
  const parsed = parseEvalArgs(args);
  if (!parsed) {
    say(`usage: ${EVAL_USAGE}\n${EVAL_CASES_USAGE}`);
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

async function upgrade() {
  say("Upgrading boros");
  const git = new Git(paths.repo);
  await git.run("pull", "--ff-only");
  await execa("pnpm", ["install", "--frozen-lockfile"], { cwd: paths.repo, stdio: "inherit" });
  await execa("pnpm", ["build"], { cwd: paths.repo, stdio: "inherit" });
  if (platform() === "darwin")
    await execa("launchctl", ["kickstart", "-k", `gui/${process.getuid?.()}/${LABEL}`], { reject: false });
  ok("upgraded; the heart migrates its database on start");
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "install":
      return install();
    case "start": {
      const { startHeart } = await import("../main");
      await startHeart({ demo: rest.includes("--demo") });
      return;
    }
    case "stop":
      await execa("launchctl", ["bootout", `gui/${process.getuid?.()}/${LABEL}`], { reject: false });
      return ok("heart stopped");
    case "pair":
      return pair();
    case "doctor":
      process.exitCode = (await doctor(rest.includes("--isolation"))) > 0 ? 1 : 0;
      return;
    case "upgrade":
      return upgrade();
    case "eval":
      process.exitCode = await evals(rest);
      return;
    default: {
      const request = controlRequest([cmd ?? "", ...rest]);
      if (!request) {
        say("usage: boros <install | start [--demo] | stop | pair | doctor [--isolation] | upgrade>");
        say(`       ${EVAL_USAGE}`);
        say(`       ${EVAL_CASES_USAGE.replaceAll("\n", "\n       ")}`);
        say(`\nControl the running heart from this Mac:\n${CONTROL_USAGE}`);
        return;
      }
      if (!existsSync(paths.cliToken)) {
        fail(`no CLI token at ${paths.cliToken}: start the heart once (it creates it)`);
        process.exitCode = 1;
        return;
      }
      const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
      try {
        say(
          await sendControl(
            { token: readFileSync(paths.cliToken, "utf8").trim(), port: settings.get().web.port, fetch },
            request,
          ),
        );
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
        process.exitCode = 1;
      }
    }
  }
}

void main();
