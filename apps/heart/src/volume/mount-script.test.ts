import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";

const MOUNT_SCRIPT = join(import.meta.dirname, "../../scripts/mount-volume.sh");

/** Stubs of hdiutil, diskutil, mount, osascript and sleep that record their calls and read their outcome from files. */
const STUBS: Record<string, string> = {
  hdiutil: `echo "hdiutil $*" >> "$STATE/calls"
case "$2" in
  -nobrowse)
    n=$(( $(cat "$STATE/plain-count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$STATE/plain-count"
    if [ "$n" -ge "$(cat "$STATE/plain-ok-at" 2>/dev/null || echo 999)" ]; then touch "$STATE/mounted"; exit 0; fi
    echo "hdiutil: attach failed - no mountable file systems" >&2; exit 1 ;;
  -nomount)
    printf '/dev/disk5\\tGUID_partition_scheme\\t\\n/dev/disk5s2\\t7C3457EF-0000-11AA-AA11-00306543ECAC\\t\\n/dev/disk6\\tEF57347C-0000-11AA-AA11-00306543ECAC\\t\\n/dev/disk6s1\\t41504653-0000-11AA-AA11-00306543ECAC\\t\\n' ;;
esac`,
  diskutil: `echo "diskutil $*" >> "$STATE/calls"
if [ -f "$STATE/diskutil-ok" ]; then touch "$STATE/mounted"; exit 0; fi
echo "diskutil: could not mount" >&2; exit 1`,
  mount: `if [ -f "$STATE/mounted" ]; then echo "/dev/disk6s1 on $BOROS_VOLUME_MOUNT (apfs, local, nobrowse)"; fi
echo "/dev/disk3s1 on / (apfs, local, read-only)"`,
  osascript: `echo "osascript $*" >> "$STATE/calls"`,
  sleep: `echo "sleep $1" >> "$STATE/calls"`,
};

function setup(opts: { plainOkAt?: number; diskutilOk?: boolean; mounted?: boolean; image?: boolean } = {}) {
  const root = tempDir("mount");
  const state = join(root, "state");
  const bin = join(root, "bin");
  mkdirSync(state);
  mkdirSync(bin);
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const image = join(root, "borosEnv.sparsebundle");
  if (opts.image !== false) mkdirSync(image);
  if (opts.plainOkAt) writeFileSync(join(state, "plain-ok-at"), String(opts.plainOkAt));
  if (opts.diskutilOk) writeFileSync(join(state, "diskutil-ok"), "");
  if (opts.mounted) writeFileSync(join(state, "mounted"), "");
  const run = (env: Record<string, string> = {}) => {
    const r = spawnSync("/bin/sh", [MOUNT_SCRIPT], {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        STATE: state,
        BOROS_VOLUME_MOUNT: "/Volumes/borosEnv",
        BOROS_VOLUME_IMAGE: image,
        BOROS_VOLUME_BASE_DELAY: "5",
        BOROS_VOLUME_MAX_DELAY: "30",
        BOROS_VOLUME_MAX_ATTEMPTS: "6",
        HDIUTIL: join(bin, "hdiutil"),
        DISKUTIL: join(bin, "diskutil"),
        MOUNT_CMD: join(bin, "mount"),
        OSASCRIPT: join(bin, "osascript"),
        SLEEP: join(bin, "sleep"),
        ...env,
      },
    });
    const callsFile = join(state, "calls");
    const calls = existsSync(callsFile) ? readFileSync(callsFile, "utf8").trim().split("\n") : [];
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
  };
  return { image, run };
}

const sleeps = (calls: string[]) =>
  calls.filter((c) => c.startsWith("sleep ")).map((c) => Number(c.slice(6)));
const alerts = (calls: string[]) => calls.filter((c) => c.startsWith("osascript "));

describe("mount-volume.sh", () => {
  it("does nothing when the volume is already mounted", () => {
    const r = setup({ mounted: true }).run();
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([]);
  });

  it("mounts the volume with a plain attach", () => {
    const t = setup({ plainOkAt: 1 });
    const r = t.run();
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([`hdiutil attach -nobrowse ${t.image}`]);
  });

  it("falls back to attach -nomount and diskutil mount when the plain attach fails", () => {
    const t = setup({ diskutilOk: true });
    const r = t.run();
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      `hdiutil attach -nobrowse ${t.image}`,
      `hdiutil attach -nomount ${t.image}`,
      "diskutil mount -mountOptions nobrowse /dev/disk6s1",
    ]);
  });

  it("backs off exponentially up to the cap and alerts once after 3 failures", () => {
    const r = setup().run();
    expect(r.status).toBe(1);
    expect(sleeps(r.calls)).toEqual([5, 10, 20, 30, 30]);
    expect(alerts(r.calls)).toHaveLength(1);
    expect(alerts(r.calls)[0]).toContain("/Volumes/borosEnv is not mounted after 3 attempts");
    const third = r.calls.indexOf(alerts(r.calls)[0] as string);
    expect(
      r.calls.slice(0, third).filter((c) => c === "diskutil mount -mountOptions nobrowse /dev/disk6s1"),
    ).toHaveLength(3);
    expect(r.out).toContain("CRITICAL");
  });

  it("does not alert when the volume mounts before the third failure", () => {
    const r = setup({ plainOkAt: 3 }).run();
    expect(r.status).toBe(0);
    expect(sleeps(r.calls)).toEqual([5, 10]);
    expect(alerts(r.calls)).toEqual([]);
  });

  it("keeps retrying after the alert until the volume mounts", () => {
    const r = setup({ plainOkAt: 5 }).run();
    expect(r.status).toBe(0);
    expect(sleeps(r.calls)).toEqual([5, 10, 20, 30]);
    expect(alerts(r.calls)).toHaveLength(1);
  });

  it("counts a missing disk image as a failed attempt without calling hdiutil", () => {
    const r = setup({ image: false }).run({ BOROS_VOLUME_MAX_ATTEMPTS: "3" });
    expect(r.status).toBe(1);
    expect(r.calls.filter((c) => c.startsWith("hdiutil"))).toEqual([]);
    expect(alerts(r.calls)).toHaveLength(1);
    expect(r.out).toContain("not found");
  });

  it("mounts the volume by name when there is no disk image", () => {
    const r = setup({ diskutilOk: true }).run({ BOROS_VOLUME_IMAGE: "" });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["diskutil mount -mountOptions nobrowse borosEnv"]);
  });
});
