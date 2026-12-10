import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import {
  missingVolumes,
  readWaitStatus,
  VOLUME_RETRY_MS,
  type WaitForVolumesDeps,
  waitForVolumes,
  waitingMessage,
} from "./wait";

/** A fake /Volumes with a fake mount probe: a volume is mounted once its name is in `mounted`. */
function setup() {
  const root = tempDir("wait");
  const volumes = join(root, "Volumes");
  mkdirSync(volumes);
  const real = realpathSync(volumes);
  const mounted = new Set<string>();
  const logs: string[] = [];
  const notes: string[] = [];
  const sleeps: number[] = [];
  const statusFile = join(root, "support", "volume-wait.json");
  const deps: WaitForVolumesDeps = {
    volumes,
    isMountPoint: (dir) => mounted.has(dir),
    log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    notify: (title, body) => notes.push(`${title}: ${body}`),
    statusFile,
    now: () => new Date("2026-12-09T10:00:00Z"),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  return { root, volumes, real, mounted, logs, notes, sleeps, statusFile, deps };
}

describe("missingVolumes", () => {
  it("names the unmounted volume of a folder, once per volume", () => {
    const t = setup();
    const data = join(t.volumes, "borosEnv", "boros-home");
    const dev = join(t.volumes, "borosEnv", "Dev");
    expect(missingVolumes([data, dev], t.deps)).toEqual([{ volume: join(t.real, "borosEnv"), path: data }]);
  });

  it("finds nothing missing for folders on the local disk or on a mounted volume", () => {
    const t = setup();
    t.mounted.add(join(t.real, "borosEnv"));
    expect(missingVolumes([join(t.root, "home"), join(t.volumes, "borosEnv", "Dev")], t.deps)).toEqual([]);
  });
});

describe("waitForVolumes", () => {
  it("returns at once for local folders, without sleeping, notifying or writing a status", async () => {
    const t = setup();
    expect(await waitForVolumes([join(t.root, "home")], t.deps)).toEqual({ ok: true, waited: false });
    expect(t.sleeps).toEqual([]);
    expect(t.notes).toEqual([]);
    expect(existsSync(t.statusFile)).toBe(false);
  });

  it("removes a stale wait status when nothing is missing", async () => {
    const t = setup();
    mkdirSync(join(t.root, "support"));
    writeFileSync(t.statusFile, JSON.stringify({ volume: "/V", path: "/V/x", since: "2026-12-01" }));
    await waitForVolumes([join(t.root, "home")], t.deps);
    expect(existsSync(t.statusFile)).toBe(false);
  });

  it("waits for an unmounted volume every 10 seconds, reporting it, until it is mounted", async () => {
    const t = setup();
    const data = join(t.volumes, "borosEnv", "boros-home");
    const seen: Array<ReturnType<typeof readWaitStatus>> = [];
    const r = await waitForVolumes([data], {
      ...t.deps,
      sleep: async (ms) => {
        t.sleeps.push(ms);
        seen.push(readWaitStatus(t.statusFile));
        if (t.sleeps.length === 3) t.mounted.add(join(t.real, "borosEnv"));
      },
    });
    expect(r).toEqual({ ok: true, waited: true });
    expect(t.sleeps).toEqual([VOLUME_RETRY_MS, VOLUME_RETRY_MS, VOLUME_RETRY_MS]);
    expect(VOLUME_RETRY_MS).toBe(10_000);
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]).toContain(join(t.real, "borosEnv"));
    expect(t.logs.join("\n")).toContain("waiting for");
    expect(seen[0]).toMatchObject({
      volume: join(t.real, "borosEnv"),
      path: data,
      since: "2026-12-09T10:00:00.000Z",
    });
    expect(existsSync(t.statusFile)).toBe(false);
  });

  it("creates no folder on the missing volume while waiting", async () => {
    const t = setup();
    await waitForVolumes([join(t.volumes, "borosEnv", "boros-home")], {
      ...t.deps,
      sleep: async () => {
        t.mounted.add(join(t.real, "borosEnv"));
      },
    });
    expect(readdirSync(t.volumes)).toEqual([]);
  });

  it("stops waiting when asked, removing the wait status", async () => {
    const t = setup();
    let stop = false;
    const r = await waitForVolumes([join(t.volumes, "borosEnv", "boros-home")], {
      ...t.deps,
      stopped: () => stop,
      sleep: async () => {
        stop = true;
      },
    });
    expect(r).toEqual({ ok: false });
    expect(existsSync(t.statusFile)).toBe(false);
  });
});

describe("waitingMessage", () => {
  it("names the volume, the folder and since when", () => {
    const text = waitingMessage(
      {
        volume: "/Volumes/borosEnv",
        path: "/Volumes/borosEnv/boros-home",
        since: "2026-12-09T10:00:00.000Z",
      },
      new Date("2026-12-09T10:12:00Z"),
    );
    expect(text).toContain("waiting for the volume /Volumes/borosEnv");
    expect(text).toContain("/Volumes/borosEnv/boros-home");
    expect(text).toContain("since 2026-12-09T10:00:00.000Z (12 min ago)");
  });
});
