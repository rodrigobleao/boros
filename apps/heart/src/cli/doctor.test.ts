import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { IDENTITY_FILE } from "../volume/home";
import { expectedHomeId, heartLogFiles, homeChecks, installedHeartHome, stateVolumeChecks } from "./doctor";
import { heartPlist } from "./install";

const ID = "4f0cdc99-fdf0-499a-9e2f-eacdc96ea99e";

function home(identity?: string): string {
  const dir = join(tempDir("doctor"), "home");
  mkdirSync(dir);
  if (identity) writeFileSync(join(dir, IDENTITY_FILE), JSON.stringify({ id: identity }));
  return dir;
}

const plenty = () => 120;

describe("stateVolumeChecks", () => {
  it("reports a healthy state folder, its identity file and its free space", () => {
    const checks = stateVolumeChecks(home(ID), { expectedId: ID, freeGb: plenty });
    expect(checks.map((c) => c.status)).toEqual(["ok", "ok", "ok"]);
    expect(checks[1]?.text).toContain(ID);
    expect(checks[2]?.text).toBe("120.0 GB free on the state volume");
  });

  it("fails on a missing state folder", () => {
    const checks = stateVolumeChecks(join(tempDir("doctor"), "absent"), { freeGb: plenty });
    expect(checks).toEqual([{ status: "fail", text: expect.stringContaining("does not exist") }]);
  });

  it("fails when the volume is not mounted", () => {
    const root = tempDir("doctor");
    const volumes = join(root, "Volumes");
    const dir = join(volumes, "borosEnv", "boros-home");
    mkdirSync(dir, { recursive: true });
    const checks = stateVolumeChecks(dir, { volumes, isMountPoint: () => false, freeGb: plenty });
    expect(checks).toEqual([{ status: "fail", text: expect.stringContaining("is not mounted") }]);
  });

  it("fails on the wrong volume", () => {
    const checks = stateVolumeChecks(home("another"), { expectedId: ID, freeGb: plenty });
    expect(checks).toEqual([{ status: "fail", text: expect.stringContaining(`expects ${ID}`) }]);
  });

  it("warns when the state folder has no identity file", () => {
    const checks = stateVolumeChecks(home(), { freeGb: plenty });
    expect(checks[1]).toEqual({ status: "warn", text: expect.stringContaining("no identity file") });
  });

  it("warns on little free space and fails on almost none", () => {
    expect(stateVolumeChecks(home(ID), { expectedId: ID, freeGb: () => 5 })[2]?.status).toBe("warn");
    expect(stateVolumeChecks(home(ID), { expectedId: ID, freeGb: () => 0.5 })[2]?.status).toBe("fail");
  });
});

describe("expectedHomeId", () => {
  it("reads the identity from the environment first, then from the heart's plist", () => {
    const dir = tempDir("doctor");
    const plist = join(dir, "dev.boros.heart.plist");
    expect(expectedHomeId({}, plist)).toBeUndefined();
    writeFileSync(plist, heartPlist({ program: ["tsx"], repo: "/r", homeId: ID, logs: "/l", env: {} }));
    expect(expectedHomeId({}, plist)).toBe(ID);
    expect(expectedHomeId({ BOROS_HOME_ID: "env-id" }, plist)).toBe("env-id");
  });
});

describe("homeChecks", () => {
  function installed(configured: string | null) {
    const root = tempDir("doctor");
    const config = join(root, "config.yaml");
    const dir = join(root, "home");
    mkdirSync(dir);
    if (configured !== null) writeFileSync(config, `dataDir: ${dir}\n`);
    const plist = join(root, "heart.plist");
    writeFileSync(plist, heartPlist({ program: ["tsx"], repo: root, homeId: ID, logs: root, env: {} }));
    return { root, config, dir, plist };
  }

  it("fails when BOROS_HOME does not exist", () => {
    const w = installed("home");
    const missing = join(w.root, "gone");
    expect(homeChecks({ BOROS_CONFIG: w.config, BOROS_HOME: missing }, w.plist)[0]).toEqual({
      status: "fail",
      text: expect.stringContaining("does not exist"),
    });
    expect(homeChecks({ BOROS_CONFIG: w.config, BOROS_HOME: missing }, w.plist)[0]?.text).toContain(w.dir);
  });

  it("fails when BOROS_HOME is not the installed heart's data folder", () => {
    const w = installed("home");
    const [check] = homeChecks({ BOROS_CONFIG: w.config, BOROS_HOME: w.root }, w.plist);
    expect(check?.status).toBe("fail");
    expect(check?.text).toContain(`the installed heart uses ${w.dir}`);
  });

  const failures = (checks: { status: string }[]) => checks.filter((c) => c.status === "fail");

  it("says nothing without BOROS_HOME, or when it is the heart's folder", () => {
    const w = installed("home");
    expect(failures(homeChecks({ BOROS_CONFIG: w.config }, w.plist))).toEqual([]);
    expect(failures(homeChecks({ BOROS_CONFIG: w.config, BOROS_HOME: w.dir }, w.plist))).toEqual([]);
  });

  it("only reports a missing folder where no heart is installed", () => {
    const w = installed("home");
    const none = join(w.root, "none.plist");
    expect(failures(homeChecks({ BOROS_CONFIG: w.config, BOROS_HOME: w.root }, none))).toEqual([]);
    expect(
      failures(homeChecks({ BOROS_CONFIG: w.config, BOROS_HOME: join(w.root, "gone") }, none)),
    ).toHaveLength(1);
  });

  it("prints the heart's log files from its plist", () => {
    const w = installed("home");
    const plist = join(w.root, "heart.plist");
    writeFileSync(
      plist,
      "<dict><key>StandardOutPath</key><string>/Users/me/Library/Logs/boros-heart.log</string>" +
        "<key>StandardErrorPath</key><string>/Users/me/Library/Logs/boros-heart.err.log</string></dict>",
    );
    expect(homeChecks({ BOROS_CONFIG: w.config }, plist)).toContainEqual({
      status: "ok",
      text: "heart logs: /Users/me/Library/Logs/boros-heart.log and /Users/me/Library/Logs/boros-heart.err.log",
    });
  });

  it("names the default log files when no heart is installed", () => {
    expect(heartLogFiles("/Users/me/Library/LaunchAgents/dev.boros.heart.plist")).toEqual({
      out: "/Users/me/Library/Logs/boros/heart.log",
      err: "/Users/me/Library/Logs/boros/heart.err.log",
    });
  });

  it("reads the installed heart's folder from its plist, then its config file", () => {
    const w = installed("home");
    expect(installedHeartHome({ BOROS_CONFIG: w.config }, w.plist)).toEqual({
      home: w.dir,
      source: "config",
    });
    writeFileSync(w.plist, "<dict><key>BOROS_HOME</key><string>/from/plist</string></dict>");
    expect(installedHeartHome({ BOROS_CONFIG: w.config }, w.plist)).toEqual({
      home: "/from/plist",
      source: "plist",
    });
    expect(installedHeartHome({}, join(w.root, "none.plist"))).toBeNull();
  });
});
