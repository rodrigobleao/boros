import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { readConfig, writeConfig } from "../config/config";
import {
  type CommandResult,
  chooseLocations,
  heartPlist,
  imageForMount,
  install,
  LOCATION_ENV,
  migrateInstall,
  parseInstallArgs,
  plistEnv,
  plistPath,
  refreshHeartPlist,
  volumePlist,
} from "./install";

const flat = (s: string) => s.replace(/\s+/g, "");

describe("heartPlist", () => {
  const xml = heartPlist({
    program: ["/repo/apps/heart/node_modules/.bin/tsx", "/repo/apps/heart/src/main.ts"],
    repo: "/repo",
    stateDir: "/Volumes/borosEnv/boros-home",
    homeId: "abc-123",
    logs: "/Volumes/borosEnv/boros-home/logs",
    env: { PATH: "/usr/bin:/bin", BOROS_DEV_ROOT: "/Volumes/borosEnv/Dev & more" },
  });

  it("keeps the heart alive always: the boot step waits for an unmounted volume", () => {
    expect(flat(xml)).toContain("<key>KeepAlive</key><true/>");
    expect(flat(xml)).not.toContain("PathState");
  });

  it("leaves the session supervisor running when the heart exits", () => {
    expect(flat(xml)).toContain("<key>AbandonProcessGroup</key><true/>");
  });

  it("passes the state folder's identity to the heart, and escapes values", () => {
    expect(plistEnv(xml, "BOROS_HOME_ID")).toBe("abc-123");
    expect(plistEnv(xml, "PATH")).toBe("/usr/bin:/bin");
    const escaped = heartPlist({
      program: ["/t"],
      repo: "/r & co",
      stateDir: "/s",
      homeId: "x",
      logs: "/l",
      env: {},
    });
    expect(escaped).toContain("/r &amp; co");
  });

  it("leaves every location out of the plist: the config file holds them", () => {
    for (const key of LOCATION_ENV) expect(plistEnv(xml, key)).toBeNull();
  });
});

describe("volumePlist", () => {
  const xml = volumePlist({
    script: "/Users/me/Library/Application Support/boros/mount-volume.sh",
    mount: "/Volumes/borosEnv",
    image: "/Volumes/HD/borosEnv.sparsebundle",
    logs: "/Users/me/Library/Logs",
  });

  it("runs the mount script at login and whenever a file system mounts", () => {
    expect(flat(xml)).toContain("<key>StartOnMount</key><true/>");
    expect(flat(xml)).toContain("<key>RunAtLoad</key><true/>");
    expect(xml).toContain("<string>/Users/me/Library/Application Support/boros/mount-volume.sh</string>");
  });

  it("tells the script which volume and image to mount", () => {
    expect(plistEnv(xml, "BOROS_VOLUME_MOUNT")).toBe("/Volumes/borosEnv");
    expect(plistEnv(xml, "BOROS_VOLUME_IMAGE")).toBe("/Volumes/HD/borosEnv.sparsebundle");
  });

  it("leaves the image out for a volume mounted by name", () => {
    const byName = volumePlist({ script: "/s.sh", mount: "/Volumes/Env", image: null, logs: "/l" });
    expect(plistEnv(byName, "BOROS_VOLUME_IMAGE")).toBeNull();
  });
});

describe("imageForMount", () => {
  const info = `framework       : 683.100.3
driver          : 683.100.3
================================================
image-path      : /Volumes/HD/other.dmg
image-type      : read-only disk image
/dev/disk4\tGUID_partition_scheme\t
/dev/disk4s1\t48465300-0000-11AA-AA11-00306543ECAC\t/Volumes/Other
================================================
image-path      : /Volumes/HDSandisk/Dev/borosEnv/borosEnv.sparsebundle
image-type      : sparse bundle disk image
/dev/disk5\tGUID_partition_scheme\t
/dev/disk6\tEF57347C-0000-11AA-AA11-00306543ECAC\t
/dev/disk6s1\t41504653-0000-11AA-AA11-00306543ECAC\t/Volumes/borosEnv
`;

  it("finds the image mounted at a volume", () => {
    expect(imageForMount(info, "/Volumes/borosEnv")).toBe(
      "/Volumes/HDSandisk/Dev/borosEnv/borosEnv.sparsebundle",
    );
  });

  it("returns null for a volume that is not a disk image", () => {
    expect(imageForMount(info, "/Volumes/borosEnvTwo")).toBeNull();
  });
});

/** A terminal that answers each prompt with the next of `answers`, and records what was asked. */
function terminal(answers: string[], isTTY = true) {
  const input = Object.assign(new PassThrough(), { isTTY });
  const asked: string[] = [];
  const written: string[] = [];
  const output = new Writable({
    write(chunk, _enc, done) {
      const text = String(chunk);
      written.push(text);
      if (text.endsWith("]: ")) {
        asked.push(text);
        input.write(`${answers.shift() ?? ""}\n`);
      }
      done();
    },
  });
  return { input, output, asked, text: () => written.join("") };
}

function folders() {
  const root = tempDir("install");
  return { root, configFile: join(root, "config", "boros", "config.yaml"), userHome: join(root, "user") };
}

describe("parseInstallArgs", () => {
  it("reads the folders and --yes", () => {
    expect(parseInstallArgs(["--data-dir", "/d", "--dev-root=/p", "--yes"])).toEqual({
      dataDir: "/d",
      devRoot: "/p",
      yes: true,
    });
  });

  it("rejects an unknown argument or a flag without its folder", () => {
    expect(() => parseInstallArgs(["--home", "/d"])).toThrow(/unknown argument: --home/);
    expect(() => parseInstallArgs(["--data-dir"])).toThrow(/--data-dir needs a folder/);
  });
});

describe("chooseLocations", () => {
  it("asks for both folders in a terminal, offering the defaults, and writes the answers", async () => {
    const { root, configFile } = folders();
    const t = terminal([join(root, "data"), "projects"]);
    const chosen = await chooseLocations(
      { yes: false },
      { env: { HOME: root }, configFile, input: t.input, output: t.output, cwd: root },
    );
    expect(t.asked).toHaveLength(2);
    expect(t.asked[0]).toMatch(/^Data folder .*\[.*\.boros\]: $/);
    expect(t.asked[1]).toMatch(/^Projects folder .*\[.*Dev\]: $/);
    expect(chosen).toEqual({ dataDir: join(root, "data"), devRoot: join(root, "projects") });
    expect(readConfig(configFile)).toEqual(chosen);
  });

  it("keeps the location in effect when Enter is pressed: environment first, then the config file", async () => {
    const { configFile } = folders();
    writeConfig(configFile, { dataDir: "/configured/data", devRoot: "/configured/dev" });
    const t = terminal(["", ""]);
    const chosen = await chooseLocations(
      { yes: false },
      { env: { BOROS_DEV_ROOT: "/env/dev" }, configFile, input: t.input, output: t.output },
    );
    expect(t.asked[0]).toContain("[/configured/data]");
    expect(t.asked[1]).toContain("[/env/dev]");
    expect(chosen).toEqual({ dataDir: "/configured/data", devRoot: "/env/dev" });
    expect(readConfig(configFile)).toEqual(chosen);
  });

  it("asks nothing with both flags", async () => {
    const { configFile } = folders();
    const t = terminal([]);
    const chosen = await chooseLocations(
      { yes: false, dataDir: "/d", devRoot: "/p" },
      { env: {}, configFile, input: t.input, output: t.output },
    );
    expect(t.asked).toEqual([]);
    expect(readConfig(configFile)).toEqual({ dataDir: "/d", devRoot: "/p" });
    expect(chosen).toEqual({ dataDir: "/d", devRoot: "/p" });
  });

  it("asks nothing with --yes, keeping the locations in effect", async () => {
    const { configFile } = folders();
    writeConfig(configFile, { dataDir: "/configured/data", devRoot: "/configured/dev" });
    const t = terminal([]);
    const chosen = await chooseLocations(
      { yes: true },
      { env: {}, configFile, input: t.input, output: t.output },
    );
    expect(t.asked).toEqual([]);
    expect(chosen).toEqual({ dataDir: "/configured/data", devRoot: "/configured/dev" });
  });

  it("asks nothing when stdin is not a terminal, using the flags given", async () => {
    const { configFile } = folders();
    writeConfig(configFile, { dataDir: "/configured/data" });
    const t = terminal([], false);
    const chosen = await chooseLocations(
      { yes: false, devRoot: "/flag/dev" },
      { env: {}, configFile, input: t.input, output: t.output },
    );
    expect(t.asked).toEqual([]);
    expect(chosen).toEqual({ dataDir: "/configured/data", devRoot: "/flag/dev" });
  });

  it("takes the locations an older install put in the heart's plist when the config file has none", async () => {
    const { root, configFile } = folders();
    const plistFile = join(root, "heart.plist");
    writeFileSync(
      plistFile,
      "<dict><key>BOROS_HOME</key><string>/Volumes/Env/boros-home</string><key>BOROS_DEV_ROOT</key><string>/Volumes/Env/Dev</string></dict>",
    );
    const t = terminal([], false);
    const chosen = await chooseLocations(
      { yes: false },
      { env: {}, configFile, plistFile, input: t.input, output: t.output },
    );
    expect(chosen).toEqual({ dataDir: "/Volumes/Env/boros-home", devRoot: "/Volumes/Env/Dev" });
  });

  it("refuses an invalid config file, naming it", async () => {
    const { configFile } = folders();
    mkdirSync(join(configFile, ".."), { recursive: true });
    writeFileSync(configFile, "dataDir: relative\n");
    const t = terminal([], false);
    await expect(
      chooseLocations({ yes: true }, { env: {}, configFile, input: t.input, output: t.output }),
    ).rejects.toThrow(configFile);
  });
});

describe("install", () => {
  afterEach(() => vi.unstubAllEnvs());

  function run() {
    const { root, configFile, userHome } = folders();
    const gitconfig = join(root, "gitconfig");
    writeFileSync(gitconfig, "[user]\n\tname = test\n\temail = test@localhost\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", gitconfig);
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    const commands: string[][] = [];
    const deps = (argv: string[], input = terminal([], false)) =>
      install(argv, {
        env: { PATH: "/usr/bin:/bin" },
        input: input.input,
        output: input.output,
        userHome,
        configFile,
        platform: "darwin",
        nodePath: "/opt/node/bin/node",
        uid: 501,
        volumes: join(root, "Volumes"),
        run: async (cmd, args): Promise<CommandResult> => {
          commands.push([cmd, ...args]);
          return { exitCode: 1, stdout: "", stderr: "not in tests" };
        },
      });
    return { root, configFile, userHome, commands, install: deps };
  }

  it("writes the chosen folders to the config file and installs a heart agent without locations", async () => {
    const t = run();
    const data = join(t.root, "data");
    const dev = join(t.root, "dev");
    const r = await t.install(["--data-dir", data, "--dev-root", dev]);
    expect(r.ok).toBe(true);
    expect(readConfig(t.configFile)).toEqual({ dataDir: data, devRoot: dev });
    expect(existsSync(join(data, "state.db"))).toBe(false);
    expect(existsSync(join(data, "transcripts"))).toBe(true);
    expect(existsSync(join(dev, "boros-settings", ".git"))).toBe(true);
    const xml = readFileSync(plistPath(t.userHome), "utf8");
    for (const key of LOCATION_ENV) expect(plistEnv(xml, key)).toBeNull();
    expect(xml).toContain(join(t.userHome, "Library/Logs/boros/heart.log"));
    expect(xml).toContain(join(t.userHome, "Library/Logs/boros/heart.err.log"));
    expect(t.commands).toContainEqual(["launchctl", "bootstrap", "gui/501", plistPath(t.userHome)]);
  });

  it("writes the plist with the boot step as the heart's entry point", async () => {
    const t = run();
    await t.install(["--data-dir", join(t.root, "data"), "--dev-root", join(t.root, "dev")]);
    const xml = readFileSync(plistPath(t.userHome), "utf8");
    expect(xml).toContain("/apps/heart/src/boot.ts</string>");
    expect(xml).not.toContain("main.ts");
  });

  it("keeps the chosen locations on a reinstall", async () => {
    const t = run();
    const data = join(t.root, "data");
    const dev = join(t.root, "dev");
    await t.install(["--data-dir", data, "--dev-root", dev]);
    const r = await t.install([]);
    expect(r.ok && r.paths.home).toBe(data);
    expect(r.ok && r.paths.devRoot).toBe(dev);
    expect(readConfig(t.configFile)).toEqual({ dataDir: data, devRoot: dev });
  });

  it("fails on a reinstall over a plist whose prey folder is outside the projects folder, keeping that plist", async () => {
    const t = run();
    const dev = join(t.root, "dev");
    mkdirSync(join(t.userHome, "Library/LaunchAgents"), { recursive: true });
    const xml = heartPlist({
      program: ["/t"],
      repo: "/r",
      stateDir: "/s",
      homeId: "x",
      logs: "/l",
      env: {},
    }).replace(
      "<key>BOROS_HOME_ID</key>",
      "<key>BOROS_PREY_DIR</key><string>/elsewhere/prey</string><key>BOROS_HOME_ID</key>",
    );
    writeFileSync(plistPath(t.userHome), xml);
    const out = terminal([], false);
    const r = await t.install(["--data-dir", join(t.root, "data"), "--dev-root", dev], out);
    expect(r.ok).toBe(false);
    expect(out.text()).toContain("BOROS_PREY_DIR=/elsewhere/prey");
    expect(readFileSync(plistPath(t.userHome), "utf8")).toBe(xml);
  });
});

describe("migrateInstall", () => {
  const oldPlist = (logs: string) => `<plist version="1.0"><dict>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/bin</string><key>BOROS_DEV_ROOT</key><string>/Volumes/Env/Dev</string><key>BOROS_PREY_DIR</key><string>/Volumes/Env/Dev/boros-prey</string><key>BOROS_HOME</key><string>/Volumes/Env/boros-home</string><key>BOROS_HOME_ID</key><string>abc</string></dict>
  <key>StandardOutPath</key><string>${logs}/heart.log</string>
  <key>StandardErrorPath</key><string>${logs}/heart.err.log</string>
</dict></plist>`;

  it("moves an older plist's locations to the config file and its logs to ~/Library/Logs/boros", () => {
    const { configFile, userHome } = folders();
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    writeFileSync(plistPath(userHome), oldPlist("/Volumes/Env/boros-home/logs"));
    expect(migrateInstall({ userHome, configFile })).toEqual({ status: "migrated" });
    expect(readConfig(configFile)).toEqual({
      dataDir: "/Volumes/Env/boros-home",
      devRoot: "/Volumes/Env/Dev",
    });
    const xml = readFileSync(plistPath(userHome), "utf8");
    for (const key of LOCATION_ENV) expect(plistEnv(xml, key)).toBeNull();
    expect(plistEnv(xml, "BOROS_HOME_ID")).toBe("abc");
    expect(plistEnv(xml, "PATH")).toBe("/usr/bin");
    expect(xml).toContain(`<string>${join(userHome, "Library/Logs/boros/heart.log")}</string>`);
    expect(xml).toContain(`<string>${join(userHome, "Library/Logs/boros/heart.err.log")}</string>`);
  });

  it("moves an older plist to the boot step, kept alive always", () => {
    const { configFile, userHome } = folders();
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    writeFileSync(
      plistPath(userHome),
      oldPlist(join(userHome, "Library/Logs/boros")).replace(
        "<dict>\n",
        "<dict>\n  <key>ProgramArguments</key><array><string>/r/apps/heart/node_modules/.bin/tsx</string><string>/r/apps/heart/src/main.ts</string></array>\n  <key>KeepAlive</key><dict><key>PathState</key><dict><key>/Volumes/Env/boros-home</key><true/></dict></dict>\n",
      ),
    );
    expect(migrateInstall({ userHome, configFile })).toEqual({ status: "migrated" });
    const xml = flat(readFileSync(plistPath(userHome), "utf8"));
    expect(xml).toContain("<string>/r/apps/heart/src/boot.ts</string></array>");
    expect(xml).toContain("<key>KeepAlive</key><true/>");
    expect(xml).not.toContain("PathState");
  });

  it("refuses to drop a prey folder outside the projects folder, changing nothing", () => {
    const { configFile, userHome } = folders();
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    const xml = oldPlist("/x").replace("/Volumes/Env/Dev/boros-prey", "/elsewhere/prey");
    writeFileSync(plistPath(userHome), xml);
    const r = migrateInstall({ userHome, configFile });
    expect(r.status).toBe("refused");
    expect(r.status === "refused" && r.problems.join("\n")).toContain("BOROS_PREY_DIR=/elsewhere/prey");
    expect(readFileSync(plistPath(userHome), "utf8")).toBe(xml);
    expect(existsSync(configFile)).toBe(false);
  });

  it("refuses to drop a settings folder outside the projects folder", () => {
    const { configFile, userHome } = folders();
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    const xml = oldPlist("/x").replace(
      "<key>BOROS_HOME_ID</key>",
      "<key>BOROS_SETTINGS_DIR</key><string>/elsewhere/settings</string><key>BOROS_HOME_ID</key>",
    );
    writeFileSync(plistPath(userHome), xml);
    const r = migrateInstall({ userHome, configFile });
    expect(r.status === "refused" && r.problems.join("\n")).toContain(
      "BOROS_SETTINGS_DIR=/elsewhere/settings",
    );
    expect(readFileSync(plistPath(userHome), "utf8")).toBe(xml);
  });

  it("keeps locations already in the config file", () => {
    const { configFile, userHome } = folders();
    writeConfig(configFile, { dataDir: "/chosen/data" });
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    writeFileSync(plistPath(userHome), oldPlist("/x"));
    migrateInstall({ userHome, configFile });
    expect(readConfig(configFile)).toEqual({ dataDir: "/chosen/data", devRoot: "/Volumes/Env/Dev" });
  });

  it("changes nothing in an up-to-date install", () => {
    const { configFile, userHome } = folders();
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    const xml = heartPlist({
      program: ["/t"],
      repo: "/r",
      stateDir: "/s",
      homeId: "x",
      logs: join(userHome, "Library/Logs/boros"),
      env: {},
    });
    writeFileSync(plistPath(userHome), xml);
    expect(migrateInstall({ userHome, configFile })).toEqual({ status: "unchanged" });
    expect(readFileSync(plistPath(userHome), "utf8")).toBe(xml);
    expect(existsSync(configFile)).toBe(false);
  });
});

describe("refreshHeartPlist", () => {
  afterEach(() => vi.unstubAllEnvs());

  /** A temporary LaunchAgents folder holding `xml`, and a `launchctl` on PATH that records every call. */
  function agent(xml: string | null) {
    const { root, userHome } = folders();
    mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
    const file = plistPath(userHome);
    if (xml !== null) writeFileSync(file, xml);
    const calls = join(root, "launchctl.calls");
    const fake = join(root, "launchctl");
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${calls}"\n`);
    chmodSync(fake, 0o755);
    vi.stubEnv("PATH", `${root}:${process.env.PATH}`);
    const notes: string[] = [];
    const refresh = () =>
      refreshHeartPlist({ plist: file, notify: (title, body) => notes.push(`${title}: ${body}`) });
    return { file, calls, notes, refresh };
  }

  const current = heartPlist({ program: ["/t"], repo: "/r", homeId: "x", logs: "/l", env: { PATH: "/p" } });
  const older = current.replace("<key>AbandonProcessGroup</key><true/>", "");

  it("adds AbandonProcessGroup to an older install's plist and says so, without touching launchd", () => {
    const t = agent(older);
    expect(t.refresh()).toBe(true);
    const xml = readFileSync(t.file, "utf8");
    expect(flat(xml)).toContain("<key>AbandonProcessGroup</key><true/></dict></plist>");
    expect(flat(xml).replace("<key>AbandonProcessGroup</key><true/>", "")).toBe(flat(older));
    expect(plistEnv(xml, "BOROS_HOME_ID")).toBe("x");
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]).toContain("AbandonProcessGroup");
    expect(existsSync(t.calls)).toBe(false);
  });

  it("changes nothing in a plist that has it, so the next boot stays quiet", () => {
    const t = agent(current);
    expect(t.refresh()).toBe(false);
    expect(readFileSync(t.file, "utf8")).toBe(current);
    expect(t.notes).toEqual([]);
  });

  it("creates no agent where none is installed", () => {
    const t = agent(null);
    expect(t.refresh()).toBe(false);
    expect(existsSync(t.file)).toBe(false);
    expect(t.notes).toEqual([]);
  });

  it("refuses a file that is not a property list, leaving it as it is", () => {
    const t = agent("not a plist");
    expect(() => t.refresh()).toThrow(t.file);
    expect(readFileSync(t.file, "utf8")).toBe("not a plist");
  });
});
