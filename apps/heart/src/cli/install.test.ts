import { describe, expect, it } from "vitest";
import { heartPlist, imageForMount, plistEnv, volumePlist } from "./install";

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

  it("keeps the heart alive only while the state folder exists", () => {
    expect(flat(xml)).toContain(
      "<key>KeepAlive</key><dict><key>PathState</key><dict><key>/Volumes/borosEnv/boros-home</key><true/></dict></dict>",
    );
    expect(flat(xml)).not.toContain("<key>KeepAlive</key><true/>");
  });

  it("passes the state folder and its identity to the heart", () => {
    expect(plistEnv(xml, "BOROS_HOME")).toBe("/Volumes/borosEnv/boros-home");
    expect(plistEnv(xml, "BOROS_HOME_ID")).toBe("abc-123");
    expect(plistEnv(xml, "BOROS_DEV_ROOT")).toBe("/Volumes/borosEnv/Dev & more");
    expect(xml).toContain("Dev &amp; more");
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
