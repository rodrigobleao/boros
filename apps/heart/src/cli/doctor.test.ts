import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { IDENTITY_FILE } from "../volume/home";
import { expectedHomeId, stateVolumeChecks } from "./doctor";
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
    writeFileSync(
      plist,
      heartPlist({ program: ["tsx"], repo: "/r", stateDir: "/s", homeId: ID, logs: "/l", env: {} }),
    );
    expect(expectedHomeId({}, plist)).toBe(ID);
    expect(expectedHomeId({ BOROS_HOME_ID: "env-id" }, plist)).toBe("env-id");
  });
});
