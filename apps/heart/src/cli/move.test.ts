import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { tempDir } from "../../test/temp";
import { readConfig, writeConfig } from "../config/config";
import { Db } from "../db/database";
import type { BorosPaths } from "../paths";
import { heartPlist, plistPath } from "./install";
import { type MoveDeps, move, parseMoveArgs, relocateText } from "./move";

const git = async (cwd: string, ...args: string[]) => (await execa("git", args, { cwd })).stdout.trim();

async function repo(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "test");
  await git(dir, "config", "user.email", "test@example.com");
  writeFileSync(join(dir, "README.md"), "hi\n");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "init");
}

/** A machine with boros installed: data and projects folders, a project with a card worktree, a plist. */
async function machine() {
  const root = tempDir("move");
  const data = join(root, "old-data");
  const dev = join(root, "old-dev");
  const userHome = join(root, "user");
  const configFile = join(root, "config.yaml");
  const app = join(dev, "app");
  const worktree = join(data, "worktrees", "app", "CARD-1");
  writeConfig(configFile, { dataDir: data, devRoot: dev });

  await repo(app);
  mkdirSync(join(data, "worktrees", "app"), { recursive: true });
  await git(app, "worktree", "add", "-q", "-b", "card-1", worktree);

  const settings = join(dev, "boros-settings");
  await repo(settings);
  writeFileSync(
    join(settings, "projects.yaml"),
    YAML.stringify({
      projects: [{ slug: "app", name: "app", repos: [{ name: "app", path: app, github: "me/app" }] }],
    }),
  );
  await git(settings, "add", "-A");
  await git(settings, "commit", "-q", "-m", "projects");

  const db = new Db(join(data, "state.db"));
  db.kvSet("resumable.fang:app/CARD-1", JSON.stringify({ session: "s1", cwd: worktree }));
  db.kvSet("unrelated", `${data}2/elsewhere`);
  db.close();
  writeFileSync(join(data, ".boros-home.json"), JSON.stringify({ id: "id-1", createdAt: "" }));

  const plist = plistPath(userHome);
  mkdirSync(join(userHome, "Library/LaunchAgents"), { recursive: true });
  writeFileSync(
    plist,
    heartPlist({
      program: [join(dev, "boros/node_modules/.bin/tsx"), join(dev, "boros/apps/heart/src/boot.ts")],
      repo: join(dev, "boros"),
      homeId: "id-1",
      logs: join(userHome, "Library/Logs/boros"),
      env: { PATH: "/usr/bin" },
    }),
  );

  const calls: string[] = [];
  const doctored: BorosPaths[] = [];
  const lines: string[] = [];
  const deps: MoveDeps = {
    env: { BOROS_REPO_DIR: join(dev, "boros") },
    configFile,
    userHome,
    service: {
      stop: async () => {
        calls.push("stop");
      },
      start: async () => {
        calls.push("start");
      },
    },
    doctor: async (paths) => {
      doctored.push(paths);
      return 0;
    },
    say: (line) => lines.push(line),
    volumes: join(root, "Volumes"),
    isMountPoint: () => false,
  };
  return { root, data, dev, app, worktree, settings, configFile, plist, calls, doctored, lines, deps };
}

/** Every file a test checks, to prove a refused or failed move changed none of them. */
function snapshot(m: Awaited<ReturnType<typeof machine>>): Record<string, string> {
  const files = [
    m.configFile,
    m.plist,
    join(m.settings, "projects.yaml"),
    join(m.worktree, ".git"),
    join(m.app, ".git/worktrees/CARD-1/gitdir"),
  ];
  return Object.fromEntries(files.map((f) => [f, readFileSync(f, "utf8")]));
}

function kv(dbFile: string, key: string): string | null {
  const db = new Db(dbFile);
  try {
    return db.kvGet(key);
  } finally {
    db.close();
  }
}

describe("parseMoveArgs", () => {
  it("reads both folders", () => {
    expect(parseMoveArgs(["--data-dir", "/d", "--dev-root=/p"])).toEqual({ dataDir: "/d", devRoot: "/p" });
  });

  it("needs at least one folder", () => {
    expect(() => parseMoveArgs([])).toThrow(/usage: boros move/);
    expect(() => parseMoveArgs(["--data-dir"])).toThrow(/needs a folder/);
    expect(() => parseMoveArgs(["--other", "x"])).toThrow(/unknown argument/);
  });
});

describe("relocateText", () => {
  it("rewrites whole path segments only", () => {
    const moves = [{ from: "/a/Dev", to: "/b/Dev" }];
    expect(relocateText('{"cwd":"/a/Dev/x"} /a/Dev /a/Dev2/y', moves)).toBe(
      '{"cwd":"/b/Dev/x"} /b/Dev /a/Dev2/y',
    );
  });
});

describe("move", () => {
  it("changes nothing and lists the cards in progress", async () => {
    const m = await machine();
    const db = new Db(join(m.data, "state.db"));
    db.run(
      "INSERT INTO cards(project, id, status, risk, json, updated_at) VALUES ('app', 'CARD-1', 'in_progress', 'low', '{}', 'now')",
    );
    db.close();
    const before = snapshot(m);
    const result = await move({ dataDir: join(m.root, "new-data") }, m.deps);
    expect(result).toEqual({ status: "busy", cards: [{ project: "app", id: "CARD-1" }] });
    expect(m.lines.join("\n")).toContain("app/CARD-1");
    expect(m.calls).toEqual([]);
    expect(existsSync(join(m.root, "new-data"))).toBe(false);
    expect(snapshot(m)).toEqual(before);
  });

  it("moves both folders and points everything to the new locations", async () => {
    const m = await machine();
    const newData = join(m.root, "new-data");
    const newDev = join(m.root, "new-dev");
    const result = await move({ dataDir: newData, devRoot: newDev }, m.deps);
    expect(result).toEqual({ status: "moved", doctorProblems: 0 });
    expect(m.calls).toEqual(["stop", "start"]);

    expect(readConfig(m.configFile)).toEqual({ dataDir: newData, devRoot: newDev });
    const newApp = join(newDev, "app");
    const newWorktree = join(newData, "worktrees", "app", "CARD-1");
    const projects = YAML.parse(readFileSync(join(newDev, "boros-settings/projects.yaml"), "utf8"));
    expect(projects.projects[0].repos[0].path).toBe(newApp);
    expect(await git(join(newDev, "boros-settings"), "status", "--porcelain")).toBe("");
    expect(await git(join(newDev, "boros-settings"), "log", "-1", "--format=%s")).toBe(
      "chore: move boros folders",
    );

    expect(JSON.parse(kv(join(newData, "state.db"), "resumable.fang:app/CARD-1") ?? "{}").cwd).toBe(
      newWorktree,
    );
    expect(kv(join(newData, "state.db"), "unrelated")).toBe(`${m.data}2/elsewhere`);

    expect(await git(newWorktree, "rev-parse", "--show-toplevel")).toContain("new-data");
    expect(await git(newApp, "worktree", "list", "--porcelain")).toContain(newWorktree);
    const plist = readFileSync(m.plist, "utf8");
    expect(plist).toContain(join(newDev, "boros/apps/heart/src/boot.ts"));
    expect(plist).not.toContain(m.dev);

    expect(m.doctored[0]?.home).toBe(newData);
    expect(m.doctored[0]?.devRoot).toBe(newDev);
    expect(existsSync(join(m.data, "state.db"))).toBe(true);
    expect(existsSync(join(m.app, "README.md"))).toBe(true);
    const out = m.lines.join("\n");
    expect(out).toContain(`rm -rf '${m.data}'`);
    expect(out).toContain(`rm -rf '${m.dev}'`);
  });

  it("removes the copy and starts the heart on the old locations when the copy differs", async () => {
    const m = await machine();
    const before = snapshot(m);
    const target = join(m.root, "new-data");
    const result = await move(
      { dataDir: target },
      {
        ...m.deps,
        copy: async (from, to) => {
          await execa("cp", ["-R", from, to]);
          rmSync(join(to, ".boros-home.json"));
        },
      },
    );
    expect(result.status).toBe("failed");
    expect(m.calls).toEqual(["stop", "start"]);
    expect(existsSync(target)).toBe(false);
    expect(snapshot(m)).toEqual(before);
  });

  it("refuses a copy of state.db that fails its integrity check", async () => {
    const m = await machine();
    const target = join(m.root, "new-data");
    const result = await move(
      { dataDir: target },
      {
        ...m.deps,
        copy: async (from, to) => {
          await execa("cp", ["-R", from, to]);
          const file = join(to, "state.db");
          const bytes = readFileSync(file);
          bytes.fill(0, 0, 16);
          writeFileSync(file, bytes);
        },
      },
    );
    expect(result.status).toBe("failed");
    expect(existsSync(target)).toBe(false);
    expect(m.calls).toEqual(["stop", "start"]);
  });

  it("restores every switched file when a step of the switch fails", async () => {
    const m = await machine();
    const before = snapshot(m);
    const kvBefore = kv(join(m.data, "state.db"), "resumable.fang:app/CARD-1");
    let starts = 0;
    const result = await move(
      { dataDir: join(m.root, "new-data") },
      {
        ...m.deps,
        service: {
          stop: async () => {
            m.calls.push("stop");
          },
          start: async () => {
            m.calls.push("start");
            starts++;
            if (starts === 1) throw new Error("launchctl bootstrap failed");
          },
        },
      },
    );
    expect(result).toEqual({ status: "failed", error: "launchctl bootstrap failed" });
    // The data-only move repaired the worktree links of the repository that stays: they are back as they were.
    expect(snapshot(m)).toEqual(before);
    expect(kv(join(m.data, "state.db"), "resumable.fang:app/CARD-1")).toBe(kvBefore);
    expect(await git(m.worktree, "status", "--porcelain")).toBe("");
    expect(existsSync(join(m.root, "new-data"))).toBe(false);
    expect(m.calls).toEqual(["stop", "start", "stop", "start"]);
  });

  it("refuses a target on a volume that is not mounted, before stopping the heart", async () => {
    const m = await machine();
    const before = snapshot(m);
    mkdirSync(join(m.root, "Volumes", "External"), { recursive: true });
    const result = await move({ dataDir: join(m.root, "Volumes", "External", "boros") }, m.deps);
    expect(result.status).toBe("refused");
    expect(m.lines.join("\n")).toContain("is not mounted");
    expect(m.calls).toEqual([]);
    expect(snapshot(m)).toEqual(before);
  });

  it("refuses a target that is not writable, before stopping the heart", async () => {
    const m = await machine();
    const locked = join(m.root, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o555);
    try {
      const result = await move({ devRoot: join(locked, "Dev") }, m.deps);
      expect(result.status).toBe("refused");
      expect(m.lines.join("\n")).toContain("is not writable");
      expect(m.calls).toEqual([]);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("refuses a target that already holds files", async () => {
    const m = await machine();
    const target = join(m.root, "full");
    mkdirSync(target);
    writeFileSync(join(target, "x"), "x");
    const result = await move({ dataDir: target }, m.deps);
    expect(result.status).toBe("refused");
    expect(m.calls).toEqual([]);
  });
});
