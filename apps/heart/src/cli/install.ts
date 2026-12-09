import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { type BorosConfig, readConfig, writeConfig } from "../config/config";
import { Git } from "../git";
import { type BorosPaths, borosPaths, DEFAULT_DATA_DIR, DEFAULT_DEV_ROOT, expandHome } from "../paths";
import { BOROS_SLUG, PREY_SLUG, Projects } from "../projects";
import { ensureIdentity, isMountPoint, resolveHome, volumeOf } from "../volume/home";

/** The launchd agent of the heart. */
export const HEART_LABEL = "dev.boros.heart";
/** The launchd agent that mounts the state volume. */
export const VOLUME_LABEL = "dev.boros.volume";
/** The volume script in the repository; `boros install` copies it outside the volume. */
export const MOUNT_SCRIPT = join(import.meta.dirname, "../../scripts/mount-volume.sh");

/** Environment variables `boros install` passes to the heart when they are set where it runs. */
export const PASSED_ENV = ["BOROS_REPO_DIR"] as const;

/**
 * Locations older installs put in the heart's plist. The config file holds them now: a reinstall or an upgrade
 * moves them there and leaves them out of the plist, so the heart and the CLI always agree.
 */
export const LOCATION_ENV = ["BOROS_HOME", "BOROS_DEV_ROOT", "BOROS_SETTINGS_DIR", "BOROS_PREY_DIR"] as const;

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function envDict(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join("");
}

function plist(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${body}
</dict></plist>
`;
}

export interface HeartPlistOptions {
  /** The tsx binary and the heart's entry point. */
  program: string[];
  repo: string;
  /**
   * The real state folder. No longer part of the plist: the boot step waits for its volume (HEART-73), so launchd
   * keeps the agent alive at all times.
   */
  stateDir?: string;
  /** The state folder's identity, which the heart checks at boot (BOROS_HOME_ID). */
  homeId: string;
  /** Folder of heart.log and heart.err.log (~/Library/Logs/boros). */
  logs: string;
  env: Record<string, string>;
}

/** The heart's entry point in the repository: the boot step, which waits for an unmounted volume (HEART-73). */
export function heartEntry(repo: string): string {
  return join(repo, "apps/heart/src/boot.ts");
}

/**
 * The heart's agent. It runs the boot step and is always kept alive: while the data or projects folder's volume is
 * not mounted, the boot step waits for it and reports the wait, then starts the heart; the heart's boot guard
 * refuses anything else.
 * AbandonProcessGroup: when the heart exits, launchd leaves the session supervisor it started running (ADR 0052).
 */
export function heartPlist(o: HeartPlistOptions): string {
  const env: Record<string, string> = { ...o.env, BOROS_HOME_ID: o.homeId };
  for (const key of LOCATION_ENV) delete env[key];
  return plist(`  <key>Label</key><string>${HEART_LABEL}</string>
  <key>ProgramArguments</key><array>${o.program.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${xml(o.repo)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>EnvironmentVariables</key><dict>${envDict(env)}</dict>
  <key>StandardOutPath</key><string>${xml(join(o.logs, "heart.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(o.logs, "heart.err.log"))}</string>`);
}

export interface VolumePlistOptions {
  /** The mount script, copied outside the volume. */
  script: string;
  /** Where the volume mounts (/Volumes/<name>). */
  mount: string;
  /** The disk image that holds the volume; null for a disk mounted by name. */
  image: string | null;
  /** Folder for the agent's log, outside the volume. */
  logs: string;
}

/** The volume agent: runs at login and whenever a file system mounts (the image's disk appearing). */
export function volumePlist(o: VolumePlistOptions): string {
  const env: Record<string, string> = { BOROS_VOLUME_MOUNT: o.mount };
  if (o.image) env.BOROS_VOLUME_IMAGE = o.image;
  return plist(`  <key>Label</key><string>${VOLUME_LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(o.script)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartOnMount</key><true/>
  <key>EnvironmentVariables</key><dict>${envDict(env)}</dict>
  <key>StandardOutPath</key><string>${xml(join(o.logs, "boros-volume.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(o.logs, "boros-volume.log"))}</string>`);
}

/** The disk image mounted at `mount`, from the output of `hdiutil info`; null when no image is mounted there. */
export function imageForMount(hdiutilInfo: string, mount: string): string | null {
  for (const block of hdiutilInfo.split(/^=+$/m)) {
    const image = block.match(/^image-path\s*:\s*(.+)$/m)?.[1]?.trim();
    const mounted = block.split("\n").some((line) => line.split("\t").at(-1)?.trim() === mount);
    if (image && mounted) return image;
  }
  return null;
}

/** A string from a launchd plist's EnvironmentVariables, as `heartPlist` writes it; null when absent. */
export function plistEnv(plistXml: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const value = plistXml.match(new RegExp(`<key>${escaped}</key>\\s*<string>([^<]*)</string>`))?.[1];
  if (value === undefined) return null;
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** Removes a string from a launchd plist's EnvironmentVariables, as `heartPlist` writes it. */
export function withoutPlistEnv(plistXml: string, keys: readonly string[]): string {
  let out = plistXml;
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`<key>${escaped}</key>\\s*<string>[^<]*</string>`, "g"), "");
  }
  return out;
}

/**
 * The heart's plist from an older install, brought up to date: no location variables (the config file holds them),
 * the logs in `logs` (~/Library/Logs/boros), the boot step as entry point and no PathState on the state folder (the
 * boot step waits for its volume). Returns the same text when nothing needs to change.
 */
export function upgradeHeartPlist(plistXml: string, logs: string): string {
  return withoutPlistEnv(plistXml, LOCATION_ENV)
    .replace(/(<string>[^<]*\/apps\/heart\/src\/)main\.ts(<\/string>)/, "$1boot.ts$2")
    .replace(
      /<key>KeepAlive<\/key>\s*<dict>\s*<key>PathState<\/key>\s*<dict>[\s\S]*?<\/dict>\s*<\/dict>/,
      "<key>KeepAlive</key><true/>",
    )
    .replace(
      /(<key>StandardOutPath<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${xml(join(logs, "heart.log"))}$2`,
    )
    .replace(
      /(<key>StandardErrorPath<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${xml(join(logs, "heart.err.log"))}$2`,
    );
}

/**
 * Brings the installed heart's plist up to date at boot with the settings a self-update cannot reach (only `boros
 * install` writes the whole file): AbandonProcessGroup (ADR 0052). Only the file changes: launchd reads it when it
 * next loads the agent, and the running heart is never unloaded. True when the file changed; throws for a file it
 * cannot read as a property list.
 */
export function refreshHeartPlist(o: {
  plist: string;
  notify: (title: string, body: string) => void;
}): boolean {
  if (!existsSync(o.plist)) return false;
  const before = readFileSync(o.plist, "utf8");
  if (before.includes("<key>AbandonProcessGroup</key>")) return false;
  const after = before.replace(
    /<\/dict>\s*<\/plist>\s*$/,
    "  <key>AbandonProcessGroup</key><true/>\n</dict></plist>\n",
  );
  if (after === before)
    throw new Error(`${o.plist} is not a property list boros can update: run \`boros install\``);
  // Swapped in whole: a half-written plist would keep the heart from ever loading again.
  const next = `${o.plist}.next`;
  writeFileSync(next, after);
  renameSync(next, o.plist);
  o.notify(
    "boros updated its launchd agent",
    "Added AbandonProcessGroup to the heart's plist, so launchd leaves the session supervisor running when the heart exits. The running heart was not unloaded: launchd reads the change when it next loads the agent (login or reboot).",
  );
  return true;
}

/** Where boros keeps its data and the projects, as absolute paths. */
export interface Locations {
  dataDir: string;
  devRoot: string;
}

/**
 * The locations in effect now: the environment (BOROS_HOME, BOROS_DEV_ROOT), then the config file, then the
 * installed heart's plist of an older install (which held them before the config file), then the defaults.
 */
export function locationsInEffect(args: {
  env: NodeJS.ProcessEnv;
  config: BorosConfig;
  /** The installed heart's plist, when there is one. */
  plist?: string | null;
}): Locations {
  const fromPlist = (key: string) => (args.plist ? (plistEnv(args.plist, key) ?? undefined) : undefined);
  const pick = (envKey: string, configured: string | undefined, fallback: string) =>
    resolve(expandHome(args.env[envKey] || configured || fromPlist(envKey) || fallback));
  return {
    dataDir: pick("BOROS_HOME", args.config.dataDir, DEFAULT_DATA_DIR),
    devRoot: pick("BOROS_DEV_ROOT", args.config.devRoot, DEFAULT_DEV_ROOT),
  };
}

export interface InstallArgs {
  dataDir?: string;
  devRoot?: string;
  /** Ask nothing: keep the locations in effect. */
  yes: boolean;
}

export const INSTALL_USAGE = "boros install [--data-dir <dir>] [--dev-root <dir>] [--yes]";

/** `boros install`'s arguments; throws with the usage for anything else. */
export function parseInstallArgs(argv: string[]): InstallArgs {
  const out: InstallArgs = { yes: false };
  const fail = (problem: string): never => {
    throw new Error(`${problem}\nusage: ${INSTALL_USAGE}`);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--yes" || arg === "-y") {
      out.yes = true;
      continue;
    }
    const [flag, inline] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    if (flag !== "--data-dir" && flag !== "--dev-root") fail(`unknown argument: ${arg}`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) fail(`${flag} needs a folder`);
    if (flag === "--data-dir") out.dataDir = value;
    else out.devRoot = value;
  }
  return out;
}

export interface ChooseLocationsDeps {
  env: NodeJS.ProcessEnv;
  /** The config file to read and write. */
  configFile: string;
  /** The installed heart's plist, if any. */
  plistFile?: string;
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
  /** Folder that relative answers and flags are resolved from. */
  cwd?: string;
}

/**
 * Settles where boros keeps its data and the projects, and writes them to the config file. In a terminal it asks
 * for each folder not given by a flag, offering the location in effect now (Enter keeps it); with --yes, both
 * flags, or no terminal, it asks nothing.
 */
export async function chooseLocations(args: InstallArgs, deps: ChooseLocationsDeps): Promise<Locations> {
  const cwd = deps.cwd ?? process.cwd();
  const absolute = (p: string) => resolve(cwd, expandHome(p.trim()));
  const config = readConfig(deps.configFile);
  const plist = deps.plistFile && existsSync(deps.plistFile) ? readFileSync(deps.plistFile, "utf8") : null;
  const current = locationsInEffect({ env: deps.env, config, plist });
  const chosen: Locations = {
    dataDir: args.dataDir ? absolute(args.dataDir) : current.dataDir,
    devRoot: args.devRoot ? absolute(args.devRoot) : current.devRoot,
  };
  const interactive = !args.yes && deps.input.isTTY === true && !(args.dataDir && args.devRoot);
  if (interactive) {
    const rl = createInterface({ input: deps.input, output: deps.output, terminal: false });
    const ask = async (question: string, fallback: string) => {
      const answer = (await rl.question(`${question} [${fallback}]: `)).trim();
      return answer === "" ? fallback : absolute(answer);
    };
    try {
      if (!args.dataDir)
        chosen.dataDir = await ask("Data folder (state, worktrees, transcripts)", chosen.dataDir);
      if (!args.devRoot)
        chosen.devRoot = await ask(
          "Projects folder (your projects, boros-settings, boros-prey)",
          chosen.devRoot,
        );
    } finally {
      rl.close();
    }
  }
  writeConfig(deps.configFile, { ...config, dataDir: chosen.dataDir, devRoot: chosen.devRoot });
  return chosen;
}

/** The result of a command run by install: never throws for a non-zero exit. */
export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface InstallDeps extends Omit<ChooseLocationsDeps, "configFile" | "plistFile"> {
  /** The user's home folder: ~/.config, ~/Library/LaunchAgents, ~/Library/Logs, ~/Library/Application Support. */
  userHome: string;
  /** The config file (~/.config/boros/config.yaml). */
  configFile: string;
  platform: NodeJS.Platform;
  /** Runs gh, launchctl and hdiutil. */
  run: (cmd: string, args: string[]) => Promise<CommandResult>;
  /** The node binary the heart runs with. */
  nodePath: string;
  uid: number;
  /** Where the volume mount script comes from (the repository's). */
  mountScript?: string;
  /** The folder mount points live in (tests). */
  volumes?: string;
  /** Creates the eval suite's repository (ADR 0034) and returns its path; skipped when absent (tests). */
  ensureEvals?: (paths: BorosPaths) => Promise<string>;
}

export type InstallResult = { ok: true; paths: BorosPaths } | { ok: false };

/** The launchd plist of an agent, in the user's LaunchAgents. */
export function plistPath(userHome: string, label: string = HEART_LABEL): string {
  return join(userHome, "Library/LaunchAgents", `${label}.plist`);
}

/** The heart's log folder (heart.log, heart.err.log): outside the data folder and its volume. */
export function heartLogsIn(userHome: string): string {
  return join(userHome, "Library/Logs/boros");
}

/**
 * `boros install`: settles the data and projects folders (config file), creates the state folder, the settings
 * repository and the prey, registers boros and its prey as projects and installs the launchd agents. Safe to run
 * again: a reinstall keeps the chosen locations.
 */
export async function install(argv: string[], deps: InstallDeps): Promise<InstallResult> {
  const say = (s: string) => deps.output.write(`${s}\n`);
  const ok = (s: string) => say(`  [ok]   ${s}`);
  const warn = (s: string) => say(`  [warn] ${s}`);
  const fail = (s: string) => say(`  [fail] ${s}`);
  const has = async (cmd: string, args: string[]) => (await deps.run(cmd, args)).exitCode === 0;

  say("Installing boros");
  const args = parseInstallArgs(argv);
  const heartPlistFile = plistPath(deps.userHome);
  // A reinstall writes a plist without the older one's folder variables: refuse rather than move the heart silently.
  const oldPlist = existsSync(heartPlistFile) ? readFileSync(heartPlistFile, "utf8") : null;
  const chosen = await chooseLocations(args, { ...deps, plistFile: heartPlistFile });
  const kept = oldPlist ? customFolders(oldPlist, heartPlistFile, chosen.devRoot) : [];
  if (kept.length > 0) {
    for (const problem of kept) fail(problem);
    return { ok: false };
  }
  ok(`config ${deps.configFile}: data in ${chosen.dataDir}, projects in ${chosen.devRoot}`);
  const paths = borosPaths({
    ...deps.env,
    BOROS_CONFIG: deps.configFile,
    BOROS_HOME: chosen.dataDir,
    BOROS_DEV_ROOT: chosen.devRoot,
  });

  // Never create the state folder where an unmounted volume should be: it would hide the real state.
  const realHome = resolveHome(paths.home);
  const volume = volumeOf(realHome, deps.volumes);
  if (volume && !isMountPoint(volume)) {
    fail(`the volume ${volume} that holds ${realHome} is not mounted: mount it, then run install again`);
    return { ok: false };
  }
  for (const d of [
    paths.home,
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
  const ghReady = await has("gh", ["auth", "status"]);
  if (!existsSync(join(paths.settingsRepo, ".git"))) {
    const sgit = new Git(paths.settingsRepo);
    await sgit.run("init", "-q", "-b", "main");
    writeFileSync(
      join(paths.settingsRepo, "README.md"),
      "# boros-settings\n\nYour boros settings and project registry. Committed automatically by boros.\n",
    );
    await sgit.commitAll("chore: init boros-settings");
    if (ghReady) {
      const r = await deps.run("gh", [
        "repo",
        "create",
        "boros-settings",
        "--private",
        "--source",
        paths.settingsRepo,
        "--push",
      ]);
      r.exitCode === 0
        ? ok("created private GitHub repo boros-settings")
        : warn(`could not create boros-settings on GitHub: ${r.stderr.trim()}`);
    } else warn("gh is not logged in: boros-settings stays local until you run `gh auth login` and push it");
  }
  ok(`settings repo ${paths.settingsRepo}`);

  // The eval suite (ADR 0034): a private repository no agent session can read or write.
  if (deps.ensureEvals) ok(`eval suite ${await deps.ensureEvals(paths)}`);

  // The heart clones private repositories (new projects, reference implementations) over HTTPS with gh's token.
  if (ghReady) {
    (await has("gh", ["auth", "setup-git"]))
      ? ok("git uses your GitHub login for HTTPS")
      : warn("could not run `gh auth setup-git`: cloning private repositories may fail");
  }

  // The prey lives in its own repository (boros-prey), next to your projects.
  if (!existsSync(paths.prey)) {
    (await has("gh", ["repo", "clone", "boros-prey", paths.prey]))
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
      repos: [{ name: "boros-prey", path: paths.prey, github: await github(paths.prey, "me/boros-prey") }],
    });
    ok("registered the prey project");
  }

  if (deps.platform !== "darwin") {
    warn("not macOS: start the heart yourself with `pnpm boros start`");
    return { ok: true, paths };
  }
  const logs = heartLogsIn(deps.userHome);
  mkdirSync(logs, { recursive: true });
  mkdirSync(join(deps.userHome, "Library/LaunchAgents"), { recursive: true });
  const env: Record<string, string> = {
    PATH: `${deps.env.PATH ?? "/usr/bin:/bin"}:${join(deps.nodePath, "..")}`,
    NODE_OPTIONS: "--disable-warning=ExperimentalWarning",
  };
  for (const key of PASSED_ENV) {
    const value = deps.env[key];
    if (value) env[key] = value;
  }
  writeFileSync(
    heartPlistFile,
    heartPlist({
      program: [join(paths.repo, "apps/heart/node_modules/.bin/tsx"), heartEntry(paths.repo)],
      repo: paths.repo,
      homeId: identity.id,
      logs,
      env,
    }),
  );
  const domain = `gui/${deps.uid}`;
  await deps.run("launchctl", ["bootout", `${domain}/${HEART_LABEL}`]);
  await deps.run("launchctl", ["bootstrap", domain, heartPlistFile]);
  ok(
    `heart installed as a launchd service (starts at login, waits for an unmounted volume; logs in ${logs})`,
  );

  if (volume) {
    // The repository may live on the volume too: the agent's script and log stay outside it.
    const info = await deps.run("hdiutil", ["info"]);
    const image = deps.env.BOROS_VOLUME_IMAGE ?? imageForMount(info.stdout, volume);
    const support = join(deps.userHome, "Library/Application Support/boros");
    const script = join(support, "mount-volume.sh");
    mkdirSync(support, { recursive: true });
    copyFileSync(deps.mountScript ?? MOUNT_SCRIPT, script);
    chmodSync(script, 0o755);
    const volumePlistFile = plistPath(deps.userHome, VOLUME_LABEL);
    writeFileSync(
      volumePlistFile,
      volumePlist({ script, mount: volume, image, logs: join(deps.userHome, "Library/Logs") }),
    );
    await deps.run("launchctl", ["bootout", `${domain}/${VOLUME_LABEL}`]);
    await deps.run("launchctl", ["bootstrap", domain, volumePlistFile]);
    image
      ? ok(`volume agent mounts ${image} at ${volume} (at login and whenever a disk appears)`)
      : warn(`no disk image found for ${volume}: the volume agent mounts it by name with diskutil`);
  }
  return { ok: true, paths };
}

/** What `migrateInstall` did with an older install's heart agent. */
export type MigrateResult =
  | { status: "migrated" }
  | { status: "unchanged" }
  /** The plist sets a folder the config file cannot hold: it is left as it is, never dropped silently. */
  | { status: "refused"; problems: string[] };

/** Folders an older plist could move away from `devRoot`; the config file only holds devRoot itself. */
const DERIVED_FOLDERS = [
  { key: "BOROS_SETTINGS_DIR", name: "boros-settings" },
  { key: "BOROS_PREY_DIR", name: "boros-prey" },
] as const;

/**
 * The settings or prey folders an older heart plist sets away from `<devRoot>/boros-settings` and
 * `<devRoot>/boros-prey`: the config file cannot hold them, so dropping the plist's variable would silently move the
 * heart to another folder. One message per folder, naming the plist, the variable and the folder expected.
 */
export function customFolders(plistXml: string, plistFile: string, devRoot: string): string[] {
  const root = expandHome(devRoot);
  return DERIVED_FOLDERS.flatMap(({ key, name }) => {
    const value = plistEnv(plistXml, key);
    const expected = join(root, name);
    return value !== null && resolveHome(expandHome(value)) !== resolveHome(expected)
      ? [
          `${plistFile} sets ${key}=${value}, not ${expected}: move that folder there (or link it), then try again`,
        ]
      : [];
  });
}

/**
 * Brings an older install's heart agent up to date during `boros upgrade`: the locations its plist held move to the
 * config file (unless it already sets them) and the plist keeps none of them. A settings or prey folder other than the
 * one under devRoot cannot move to the config file, so then nothing changes and the result names the problem.
 */
export function migrateInstall(deps: { userHome: string; configFile: string }): MigrateResult {
  const file = plistPath(deps.userHome);
  if (!existsSync(file)) return { status: "unchanged" };
  const before = readFileSync(file, "utf8");
  const config = readConfig(deps.configFile);
  const dataDir = config.dataDir ?? plistEnv(before, "BOROS_HOME") ?? undefined;
  const devRoot = config.devRoot ?? plistEnv(before, "BOROS_DEV_ROOT") ?? undefined;
  const problems = customFolders(before, file, devRoot ?? DEFAULT_DEV_ROOT);
  if (problems.length > 0) return { status: "refused", problems };
  if (dataDir !== config.dataDir || devRoot !== config.devRoot)
    writeConfig(deps.configFile, {
      ...config,
      ...(dataDir ? { dataDir } : {}),
      ...(devRoot ? { devRoot } : {}),
    });
  const logs = heartLogsIn(deps.userHome);
  const after = upgradeHeartPlist(before, logs);
  if (after === before) return { status: "unchanged" };
  mkdirSync(logs, { recursive: true });
  writeFileSync(file, after);
  return { status: "migrated" };
}
