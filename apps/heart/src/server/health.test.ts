import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HealthReport, HeartRuns } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { borosPaths } from "../paths";
import { SettingsStore } from "../settings/store";
import { createApp } from "./app";
import { HEALTH_PROBE_TIMEOUT_MS, probeDatabase, readBuild } from "./health";

const TOKEN = "a".repeat(64);
const brain = join(import.meta.dirname, "../../../../brain");
const NOW = "2026-12-08T12:00:00.000Z";

const open: Array<{ heart?: Heart; db: Db }> = [];
afterEach(() => {
  for (const o of open.splice(0)) {
    o.heart?.stop();
    o.db.close();
  }
});

function setup(authDisabled = false) {
  const root = tempDir("health");
  const paths = borosPaths({
    BOROS_CONFIG: join(root, "config.yaml"),
    BOROS_HOME: join(root, "home"),
    BOROS_DEV_ROOT: join(root, "Dev"),
    BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
    BOROS_REPO_DIR: join(import.meta.dirname, "../../../.."),
    BOROS_PREY_DIR: join(import.meta.dirname, "../../test/fixtures/prey"),
  });
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(paths.settingsRepo, "settings.yaml"),
    changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
  });
  const db = new Db(join(root, "state.db"));
  const heart = new Heart({
    log: { warn: () => {} },
    paths,
    db,
    settings,
    backend: new MemoryBackend(),
    adapters: {},
    signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    agentTempDirs: [],
    now: () => new Date(NOW),
  });
  open.push({ heart, db });
  const { app } = createApp({
    heart,
    settings,
    passkeys: { valid: () => true, elevated: () => true } as never,
    uiDist: join(root, "no-ui"),
    settingsRepo: paths.settingsRepo,
    authDisabled,
    cliToken: TOKEN,
  });
  const get = (headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
    app.request("/api/health", { headers });
  const read = async () => HealthReport.parse(await (await get()).json());
  return { heart, db, root, get, read };
}

describe("GET /api/health", () => {
  it("answers the CLI token with a version 1 report of a healthy heart", async () => {
    const { get } = setup();
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    const report = HealthReport.parse(body);
    // The folder the heart runs from, for `boros status`; version 1 readers ignore it.
    expect(body).toEqual({ ...report, checkout: join(import.meta.dirname, "../../../..") });
    expect(HeartRuns.parse(body)).toEqual({ heart: report.heart, checkout: expect.any(String) });
    expect(report).toMatchObject({
      contract: 1,
      lastTickAt: null,
      database: { writable: true, error: null },
      update: { state: "idle", drainDeadline: null },
      runningCards: 0,
    });
    expect(report.heart.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(report.heart.version).not.toBe("unknown");
    expect(report.heart.version).not.toBe("1.0.0");
    expect(report.heart.version).toMatch(/^\d+\.\d+\.\d+(-dev\+[0-9a-f]{7})?$/);
    expect(report.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it("reports when the control loop last ticked", async () => {
    const { heart, read } = setup();
    await heart.tick();
    expect((await read()).lastTickAt).toBe(NOW);
  });

  it("writes to the database on every request", async () => {
    const { db, read } = setup();
    expect(db.kvGet("health.probe")).toBeNull();
    await read();
    expect(db.kvGet("health.probe")).not.toBeNull();
  });

  it("reports a failed write probe with its error", async () => {
    const { db, get } = setup();
    db.raw.exec("PRAGMA query_only = ON");
    const res = await get();
    expect(res.status).toBe(200);
    const report = HealthReport.parse(await res.json());
    expect(report.database.writable).toBe(false);
    expect(report.database.error).toContain("readonly");
  });

  it("answers within the probe timeout while another writer holds the database", async () => {
    const { db, root, read } = setup();
    const other = new Db(join(root, "state.db"));
    open.push({ db: other });
    other.raw.exec("BEGIN IMMEDIATE");
    const started = Date.now();
    const report = await read();
    const took = Date.now() - started;
    other.raw.exec("ROLLBACK");
    expect(report.database).toMatchObject({ writable: false, error: expect.stringContaining("locked") });
    // Well under the database's usual 5 s busy timeout.
    expect(took).toBeLessThan(HEALTH_PROBE_TIMEOUT_MS + 3_000);
    expect(db.get<{ timeout: number }>("PRAGMA busy_timeout")?.timeout).toBe(5_000);
  });

  it.each([
    ["no token", {}],
    ["a wrong token", { authorization: `Bearer ${"b".repeat(64)}` }],
    ["a proxied request", { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": "1.2.3.4" }],
  ])("answers 401 and reveals nothing to %s, even with a passkey session", async (_name, headers) => {
    const { db, get } = setup(true);
    const res = await get(headers as Record<string, string>);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthenticated" });
    expect(db.kvGet("health.probe")).toBeNull();
  });
});

describe("the health report's build", () => {
  const repo = () => {
    const dir = tempDir("build");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir })
        .toString()
        .trim();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "init");
    return { dir, git };
  };

  it("takes the version from the release tag of the booted commit", async () => {
    const { dir, git } = repo();
    git("tag", "v2.0.0");
    expect(await readBuild(dir)).toEqual({
      version: "2.0.0",
      commit: git("rev-parse", "HEAD"),
      checkout: dir,
    });
  });

  it("says <latest tag>-dev+<short sha> on main past a release, never the package version", async () => {
    const { dir, git } = repo();
    git("tag", "v0.3.5");
    git("tag", "v0.4.0");
    git("commit", "-q", "--allow-empty", "-m", "fix: after the release");
    const sha = git("rev-parse", "HEAD");
    expect(await readBuild(dir)).toEqual({
      version: `0.4.0-dev+${sha.slice(0, 7)}`,
      commit: sha,
      checkout: dir,
    });
  });

  it("says 0.0.0-dev+<short sha> before the first release", async () => {
    const { dir, git } = repo();
    const sha = git("rev-parse", "HEAD");
    expect(await readBuild(dir)).toEqual({
      version: `0.0.0-dev+${sha.slice(0, 7)}`,
      commit: sha,
      checkout: dir,
    });
  });

  it("says unknown for a folder that is no checkout", async () => {
    const dir = join(tempDir("none"), "missing");
    expect(await readBuild(dir)).toEqual({ version: "unknown", commit: null, checkout: dir });
  });

  it("reports a closed database as not writable", () => {
    const db = new Db(":memory:");
    db.close();
    expect(probeDatabase(db)).toMatchObject({ writable: false, error: expect.any(String) });
  });
});

describe("package versions", () => {
  it("are 0.0.0 in every package.json: the release tag is the version (HEART-110)", () => {
    const root = join(import.meta.dirname, "../../../..");
    const manifests = ["package.json", "apps/heart", "apps/ui", "apps/supervisor", "packages/shared"].map(
      (p) => (p.endsWith(".json") ? join(root, p) : join(root, p, "package.json")),
    );
    for (const file of manifests)
      expect([file, JSON.parse(readFileSync(file, "utf8")).version]).toEqual([file, "0.0.0"]);
  });
});
