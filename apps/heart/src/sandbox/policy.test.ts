import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { FakeAdapter } from "../runtimes/fake";
import type { PermissionLevel } from "../runtimes/types";
import { SessionManager } from "../sessions/manager";
import { SettingsStore } from "../settings/store";
import { buildPolicy, seatbeltProfile, sensitivePaths } from "./policy";

const brain = join(import.meta.dirname, "../../../../brain");

function setup() {
  // Resolved, so that paths in assertions are the real ones the policy gives (/tmp is /private/tmp on macOS).
  const home = realpathSync(tempDir("policy"));
  const storesDir = join(home, "stores");
  const lockRoot = join(home, "tmp");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(home, "settings.yaml"),
    changelogFile: join(home, "changelog.jsonl"),
  });
  const policy = (level: PermissionLevel, project: string | null = "app") =>
    buildPolicy({
      settings: settings.get(),
      runtime: "fake",
      level,
      project,
      storesDir,
      lockRoot,
      workDir: "/work",
      readDirs: [],
      allowWebSearch: false,
    });
  return { home, storesDir, lockRoot, settings, policy };
}

describe("buildPolicy cache dirs", () => {
  it("gives an executor its project's caches, creates them and points the tools at them", () => {
    const { storesDir, lockRoot, policy } = setup();
    const p = policy("executor");
    const dir = (tool: string) => join(storesDir, "app", tool);
    const uid = String(process.getuid?.() ?? 0);
    const locks = [
      join(lockRoot, `pnpm-store-operation-locks-${uid}`),
      join(lockRoot, `pnpm-dir-locks-${uid}`),
    ];
    expect(p.writable).toEqual(["/work", dir("pnpm"), ...locks, dir("npm"), dir("yarn")]);
    for (const l of locks) expect(existsSync(l)).toBe(true);
    for (const tool of ["pnpm", "npm", "yarn"]) expect(existsSync(dir(tool))).toBe(true);
    expect(p.env).toEqual({
      npm_config_store_dir: dir("pnpm"),
      pnpm_config_store_dir: dir("pnpm"),
      npm_config_cache: dir("npm"),
      YARN_CACHE_FOLDER: dir("yarn"),
      YARN_GLOBAL_FOLDER: dir("yarn"),
    });
    expect(() => policy("executor")).not.toThrow();
  });

  it.each(["planner", "investigator"] as const)("gives a %s no cache dir and no variables", (level) => {
    const { storesDir, policy } = setup();
    const p = policy(level);
    expect(p.writable).toEqual([]);
    expect(p.env).toEqual({});
    expect(existsSync(storesDir)).toBe(false);
  });

  it("gives no caches to a session outside a project", () => {
    const { policy } = setup();
    expect(policy("executor", null).writable).toEqual(["/work"]);
    expect(policy("executor", null).env).toEqual({});
  });

  it("never lets a project write another project's caches", () => {
    const { storesDir, policy } = setup();
    const a = policy("executor", "alpha");
    const b = policy("executor", "beta");
    const within = (paths: string[], project: string) =>
      paths.filter((p) => `${p}/`.startsWith(`${join(storesDir, project)}/`));
    expect(within(a.writable, "beta")).toEqual([]);
    expect(within(b.writable, "alpha")).toEqual([]);
    // Neither the shared root nor a whole project folder is writable.
    expect(a.writable).not.toContain(storesDir);
    expect(a.writable).not.toContain(join(storesDir, "alpha"));
    expect(Object.values(a.env).filter((v) => b.writable.includes(v))).toEqual([]);
  });

  it.each(["..", "../beta", "a/b", ""])("rejects the project slug %j", (slug) => {
    const { policy } = setup();
    expect(() => policy("executor", slug)).toThrow(/invalid project slug/);
  });

  it("refuses a cache dir replaced by a link to somewhere else", () => {
    const { home, storesDir, policy } = setup();
    policy("executor");
    const target = join(home, "elsewhere");
    mkdirSync(target);
    rmSync(join(storesDir, "app/npm"), { recursive: true });
    symlinkSync(target, join(storesDir, "app/npm"), "dir");
    expect(() => policy("executor")).toThrow(/not a real directory/);
  });

  it("reaches the runtime adapter from a session, under the state folder", () => {
    const { home, storesDir, settings } = setup();
    settings.update({ runtimes: { fake: { enabled: true } } });
    const fake = new FakeAdapter();
    const sessions = new SessionManager({
      db: new Db(":memory:"),
      hub: new Hub(),
      settings,
      adapters: { fake },
      transcriptsDir: join(home, "transcripts"),
      usage: { onRateLimit: () => {} },
      isolated: () => true,
      brainVersion: "1.0.0",
    });
    const info = sessions.start({
      project: "app",
      kind: "fang",
      role: "fang",
      risk: null,
      title: "t",
      cardId: null,
      cwd: home,
      level: "executor",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
      override: { runtime: "fake", tier: "standard" },
    });
    expect(fake.sessions[0]?.sandbox.env.npm_config_cache).toBe(join(storesDir, "app/npm"));
    expect(fake.sessions[0]?.sandbox.writable).toContain(join(storesDir, "app/npm"));
    sessions.end(info.id);
  });
});

describe("buildPolicy session temp dir", () => {
  const withTemp = (level: PermissionLevel) => {
    const { home, settings, storesDir } = setup();
    const dir = join(home, "session-tmp", "s1");
    const p = buildPolicy({
      settings: settings.get(),
      runtime: "fake",
      level,
      project: null,
      storesDir,
      workDir: "/work",
      readDirs: [],
      allowWebSearch: false,
      tempDir: dir,
    });
    return { p, dir: realpathSync(dir) };
  };

  it("points an executor's temp variables at its own folder, which it may write", () => {
    const { p, dir } = withTemp("executor");
    for (const name of ["TMPDIR", "TMP", "TEMP", "CLAUDE_CODE_TMPDIR"]) expect(p.env[name]).toBe(dir);
    expect(p.writable).toContain(dir);
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
  });

  it.each(["planner", "investigator"] as const)(
    "points a read-only %s's temp variables at its own folder and lists nothing writable",
    (level) => {
      const { p, dir } = withTemp(level);
      expect(p.writable).toEqual([]);
      expect(p.env.TMPDIR).toBe(dir);
    },
  );

  it("refuses a session temp folder swapped for a link", () => {
    const { home, settings, storesDir } = setup();
    const dir = join(home, "s1");
    symlinkSync("/etc", dir);
    expect(() =>
      buildPolicy({
        settings: settings.get(),
        runtime: "fake",
        level: "executor",
        project: null,
        storesDir,
        workDir: "/work",
        readDirs: [],
        allowWebSearch: false,
        tempDir: dir,
      }),
    ).toThrow("not a real directory");
  });
});

describe("buildPolicy lock dirs", () => {
  it("removes links planted in a shared lock dir before a session", () => {
    const { lockRoot, policy } = setup();
    policy("executor");
    const lock = join(lockRoot, `pnpm-dir-locks-${process.getuid?.() ?? 0}`);
    mkdirSync(join(lock, "nested"), { recursive: true });
    symlinkSync("/etc/hosts", join(lock, "planted"));
    symlinkSync("/etc/hosts", join(lock, "nested", "planted"));
    policy("executor");
    expect(existsSync(join(lock, "nested"))).toBe(true);
    expect(() => lstatSync(join(lock, "planted"))).toThrow();
    expect(() => lstatSync(join(lock, "nested", "planted"))).toThrow();
  });

  it("refuses a lock dir that was swapped for a link", () => {
    const { lockRoot, policy } = setup();
    const lock = join(lockRoot, `pnpm-store-operation-locks-${process.getuid?.() ?? 0}`);
    mkdirSync(lockRoot, { recursive: true });
    symlinkSync("/etc", lock);
    expect(() => policy("executor")).toThrow("not a real directory");
  });

  it("gives planners and reviewers no lock dirs", () => {
    const { lockRoot, policy } = setup();
    expect(policy("planner").writable).toEqual([]);
    expect(policy("investigator").writable).toEqual([]);
    expect(existsSync(lockRoot)).toBe(false);
  });
});

describe("paths no agent may read", () => {
  const state = (home: string) => ({
    db: join(home, "state.db"),
    vapid: join(home, "vapid.json"),
    cliToken: join(home, "cli-token"),
    transcripts: join(home, "transcripts"),
    logs: join(home, "logs"),
    heartLogs: "/Users/me/Library/Logs/boros",
  });

  it("include the local CLI token, which controls the heart (ADR 0022)", () => {
    expect(sensitivePaths(state("/Users/me/.boros"), "/Users/me")).toContain("/Users/me/.boros/cli-token");
  });

  it("cover boros's state at its configured location, not a hard-coded ~/.boros", () => {
    const denied = sensitivePaths(state("/Volumes/Env/boros-home"), "/Users/me");
    for (const file of [
      "state.db",
      "state.db-wal",
      "state.db-shm",
      "vapid.json",
      "cli-token",
      "transcripts",
      "logs",
    ])
      expect(denied).toContain(`/Volumes/Env/boros-home/${file}`);
    expect(denied).toContain("/Users/me/Library/Logs/boros");
    expect(denied.some((p) => p.includes(".boros"))).toBe(false);
  });

  it("cover the real location of a data folder reached through a symbolic link", () => {
    const root = tempDir("policy-link");
    const real = join(root, "volume", "boros-home");
    mkdirSync(real, { recursive: true });
    const link = join(root, "link");
    symlinkSync(real, link);
    const denied = sensitivePaths(state(link), "/Users/me");
    const realHome = realpathSync(real);
    for (const file of [
      "state.db",
      "state.db-wal",
      "state.db-shm",
      "vapid.json",
      "cli-token",
      "transcripts",
      "logs",
    ])
      expect(denied).toContain(join(realHome, file));
  });

  it("cover the watchdog's database backups next to state.db", () => {
    const denied = sensitivePaths(state("/Volumes/Env/boros-home"), "/Users/me");
    expect(denied).toContain("/Volumes/Env/boros-home/backups");
  });

  it("cover the real location of the backups of a data folder reached through a symbolic link", () => {
    const root = tempDir("policy-backups-link");
    const real = join(root, "volume", "boros-home");
    mkdirSync(real, { recursive: true });
    const link = join(root, "link");
    symlinkSync(real, link);
    const denied = sensitivePaths(state(link), "/Users/me");
    expect(denied).toContain(join(realpathSync(real), "backups"));
  });
});

describe("buildPolicy paths", () => {
  it("gives the sandbox the real location of folders reached through a symbolic link", () => {
    const { home, settings, storesDir } = setup();
    const real = join(home, "real-dev", "app");
    mkdirSync(real, { recursive: true });
    symlinkSync(join(home, "real-dev"), join(home, "dev"));
    const linked = join(home, "dev", "app");
    const p = buildPolicy({
      settings: settings.get(),
      runtime: "fake",
      level: "executor",
      project: "app",
      storesDir,
      lockRoot: join(home, "tmp"),
      workDir: linked,
      readDirs: [linked],
      hiddenDirs: [join(home, "dev", "secret")],
      allowWebSearch: false,
    });
    expect(p.writable).toContain(realpathSync(real));
    expect(p.readable).toContain(realpathSync(real));
    expect(p.deniedReads).toContain(join(realpathSync(join(home, "real-dev")), "secret"));
  });
});

describe("the eval suite (ADR 0034)", () => {
  const LEVELS: PermissionLevel[] = ["planner", "investigator", "executor"];

  it("is denied to every session, as configured and resolved", () => {
    const { home, settings, policy } = setup();
    const evals = join(home, "evals");
    mkdirSync(evals);
    settings.update({ evals: { dir: evals } });
    for (const level of LEVELS) {
      const p = policy(level);
      expect(p.deniedReads).toContain(evals);
      expect(p.deniedReads).toContain(realpathSync(evals));
      expect(p.writable.some((w) => w.startsWith(evals) || w.startsWith(realpathSync(evals)))).toBe(false);
    }
  });

  it("is denied with the home folder expanded before it exists", () => {
    const { policy } = setup();
    expect(policy("executor").deniedReads).toContain(join(homedir(), "Dev/boros-evals"));
  });

  it("refuses a session whose working folder is inside it", () => {
    const { home, settings, storesDir } = setup();
    const evals = join(home, "evals");
    settings.update({ evals: { dir: evals } });
    for (const level of LEVELS)
      expect(() =>
        buildPolicy({
          settings: settings.get(),
          runtime: "fake",
          level,
          project: "app",
          storesDir,
          lockRoot: join(home, "tmp"),
          workDir: join(evals, "cases/X-1"),
          readDirs: [],
          allowWebSearch: false,
        }),
      ).toThrow(/eval suite/);
  });

  it("refuses a read folder inside it", () => {
    const { home, settings, storesDir } = setup();
    const evals = join(home, "evals");
    settings.update({ evals: { dir: evals } });
    expect(() =>
      buildPolicy({
        settings: settings.get(),
        runtime: "fake",
        level: "investigator",
        project: "app",
        storesDir,
        workDir: "/work",
        readDirs: [evals],
        allowWebSearch: false,
      }),
    ).toThrow(/eval suite/);
  });
});

describe("seatbeltProfile", () => {
  const policy = {
    writable: ["/work", "/stores/app/pnpm"],
    readable: ["/work"],
    deniedReads: ["/Users/me/.ssh", "/Users/me/Dev/boros-evals"],
    allowedDomains: [],
    allowedCommands: [],
    allowCommands: true,
    env: {},
  };

  it("denies every write but the policy's writable folders and the devices", () => {
    const p = seatbeltProfile(policy);
    expect(p).toContain("(deny file-write*)");
    expect(p).toMatch(
      /\(allow file-write\* .*\(literal "\/dev\/null"\).*\(subpath "\/work"\) \(subpath "\/stores\/app\/pnpm"\)\)/,
    );
  });

  it("denies reading and writing the denied paths, after every allow", () => {
    const lines = seatbeltProfile(policy).split("\n");
    expect(lines.at(-1)).toBe(
      '(deny file-read* file-write* (subpath "/Users/me/.ssh") (subpath "/Users/me/Dev/boros-evals"))',
    );
  });

  it("escapes quotes and refuses control characters in paths", () => {
    expect(seatbeltProfile({ ...policy, writable: ['/a"b'] })).toContain('(subpath "/a\\"b")');
    expect(() => seatbeltProfile({ ...policy, writable: ["/a\nb"] })).toThrow(/control character/);
  });
});
