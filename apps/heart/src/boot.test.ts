import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../test/temp";
import { type BootDeps, type BootGuardDeps, boot, bootGuard, REFUSAL_NOTIFY_EVERY_MS } from "./boot";
import { IDENTITY_FILE, readIdentity } from "./volume/home";
import { readWaitStatus, VOLUME_RETRY_MS } from "./volume/wait";

const ID = "4f0cdc99-fdf0-499a-9e2f-eacdc96ea99e";
const readOnly: string[] = [];

afterEach(() => {
  for (const dir of readOnly.splice(0)) chmodSync(dir, 0o755);
});

function setup(opts: { identity?: string; stateDb?: boolean } = {}) {
  const root = tempDir("boot");
  const home = join(root, "home");
  mkdirSync(home);
  if (opts.identity)
    writeFileSync(join(home, IDENTITY_FILE), JSON.stringify({ id: opts.identity, createdAt: "2026-12-01" }));
  if (opts.stateDb) writeFileSync(join(home, "state.db"), "");
  const logs: string[] = [];
  const notes: string[] = [];
  let clock = new Date("2026-12-08T10:00:00Z");
  const deps: BootGuardDeps = {
    log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    notify: (title, body) => notes.push(`${title}: ${body}`),
    throttleFile: join(root, "guard.json"),
    now: () => clock,
  };
  return {
    root,
    home,
    logs,
    notes,
    deps,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

describe("bootGuard", () => {
  it("lets the heart start on its own state folder", () => {
    const t = setup({ identity: ID });
    expect(bootGuard(t.home, { ...t.deps, expectedId: ID })).toEqual({ ok: true, adopted: false });
    expect(t.notes).toEqual([]);
  });

  it("refuses a missing state folder without creating it, and notifies", () => {
    const t = setup();
    const home = join(t.root, "absent", "home");
    const r = bootGuard(home, t.deps);
    expect(r).toMatchObject({ ok: false, problem: "missing" });
    expect(existsSync(join(t.root, "absent"))).toBe(false);
    expect(t.logs.join("\n")).toContain("boros will not start");
    expect(t.notes).toHaveLength(1);
  });

  it("refuses a state folder behind a symlink to an unmounted volume", () => {
    const t = setup();
    const volumes = join(t.root, "Volumes");
    mkdirSync(volumes);
    const link = join(t.root, "dot-boros");
    symlinkSync(join(volumes, "borosEnv", "boros-home"), link);
    const r = bootGuard(link, { ...t.deps, volumes, isMountPoint: () => false });
    expect(r).toMatchObject({ ok: false, problem: "not-mounted" });
    expect(readdirSync(volumes)).toEqual([]);
  });

  it("refuses a stray folder left where the volume should be mounted", () => {
    const t = setup();
    const volumes = join(t.root, "Volumes");
    const home = join(volumes, "borosEnv", "boros-home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, IDENTITY_FILE), JSON.stringify({ id: ID }));
    const r = bootGuard(home, { ...t.deps, volumes, isMountPoint: () => false, expectedId: ID });
    expect(r).toMatchObject({ ok: false, problem: "not-mounted" });
  });

  it("accepts the state folder on a mounted volume", () => {
    const t = setup();
    const volumes = join(t.root, "Volumes");
    const home = join(volumes, "borosEnv", "boros-home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, IDENTITY_FILE), JSON.stringify({ id: ID }));
    const mounted = (dir: string) => dir === join(realpathSync(volumes), "borosEnv");
    expect(bootGuard(home, { ...t.deps, volumes, isMountPoint: mounted, expectedId: ID }).ok).toBe(true);
  });

  it("refuses a read-only state folder", () => {
    const t = setup({ identity: ID });
    chmodSync(t.home, 0o555);
    readOnly.push(t.home);
    expect(bootGuard(t.home, { ...t.deps, expectedId: ID })).toMatchObject({
      ok: false,
      problem: "read-only",
    });
    expect(t.notes).toHaveLength(1);
  });

  it("refuses a state folder that carries another identity", () => {
    const t = setup({ identity: "another-boros", stateDb: true });
    const r = bootGuard(t.home, { ...t.deps, expectedId: ID });
    expect(r).toMatchObject({ ok: false, problem: "wrong-identity" });
    expect(readIdentity(t.home)?.id).toBe("another-boros");
  });

  it("refuses a folder without an identity file when one is expected", () => {
    const t = setup({ stateDb: true });
    expect(bootGuard(t.home, { ...t.deps, expectedId: ID })).toMatchObject({
      ok: false,
      problem: "no-identity",
    });
    expect(readIdentity(t.home)).toBeNull();
  });

  it("refuses an empty folder that holds no boros state", () => {
    const t = setup();
    expect(bootGuard(t.home, t.deps)).toMatchObject({ ok: false, problem: "no-identity" });
    expect(readIdentity(t.home)).toBeNull();
  });

  it("gives an identity to a state folder from before identity files", () => {
    const t = setup({ stateDb: true });
    expect(bootGuard(t.home, t.deps)).toEqual({ ok: true, adopted: true });
    expect(readIdentity(t.home)?.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("notifies the same refusal once an hour, and a new problem at once", () => {
    const t = setup();
    const home = join(t.root, "absent");
    bootGuard(home, t.deps);
    t.advance(10_000);
    bootGuard(home, t.deps);
    expect(t.notes).toHaveLength(1);
    bootGuard(t.home, t.deps);
    expect(t.notes).toHaveLength(2);
    t.advance(REFUSAL_NOTIFY_EVERY_MS);
    bootGuard(t.home, t.deps);
    expect(t.notes).toHaveLength(3);
  });

  it("notifies again at once after the heart started once", () => {
    const t = setup({ identity: ID });
    const home = join(t.root, "absent");
    bootGuard(home, t.deps);
    bootGuard(t.home, t.deps);
    bootGuard(home, t.deps);
    expect(t.notes).toHaveLength(2);
  });
});

describe("boot", () => {
  function waiting() {
    const root = tempDir("boot-wait");
    const volumes = join(root, "Volumes");
    mkdirSync(volumes);
    const mounted = new Set<string>();
    const events: string[] = [];
    const statusFile = join(root, "support", "volume-wait.json");
    const deps: BootDeps = {
      volumes,
      isMountPoint: (dir) => mounted.has(dir),
      log: { info: (m) => events.push(`log ${m}`), error: (m) => events.push(`log ${m}`) },
      notify: (title) => events.push(`notify ${title}`),
      statusFile,
      sleep: async (ms) => {
        events.push(`sleep ${ms}`);
        if (events.filter((e) => e.startsWith("sleep")).length === 2)
          mounted.add(join(realpathSync(volumes), "borosEnv"));
      },
      start: async () => {
        events.push(`start ${existsSync(statusFile) ? "with" : "without"} wait status`);
      },
    };
    return { root, volumes, events, statusFile, deps };
  }

  it("starts the heart at once when the folders are on the local disk", async () => {
    const t = waiting();
    const r = await boot({ home: join(t.root, "home"), devRoot: join(t.root, "Dev") }, t.deps);
    expect(r).toBe(true);
    expect(t.events).toEqual(["start without wait status"]);
  });

  it("waits for the data folder's volume, creating nothing, then starts the heart without a restart", async () => {
    const t = waiting();
    const home = join(t.volumes, "borosEnv", "boros-home");
    let during: ReturnType<typeof readWaitStatus> = null;
    const r = await boot(
      { home, devRoot: join(t.root, "Dev") },
      {
        ...t.deps,
        sleep: async (ms) => {
          during ??= readWaitStatus(t.statusFile);
          await t.deps.sleep?.(ms);
        },
      },
    );
    expect(r).toBe(true);
    expect(during).toMatchObject({ path: home });
    expect(t.events.filter((e) => e.startsWith("notify"))).toHaveLength(1);
    expect(t.events.filter((e) => e.startsWith("sleep"))).toEqual([
      `sleep ${VOLUME_RETRY_MS}`,
      `sleep ${VOLUME_RETRY_MS}`,
    ]);
    expect(t.events.at(-1)).toBe("start without wait status");
    expect(existsSync(home)).toBe(false);
  });

  it("waits for the projects folder's volume too", async () => {
    const t = waiting();
    await boot({ home: join(t.root, "home"), devRoot: join(t.volumes, "borosEnv", "Dev") }, t.deps);
    expect(t.events.filter((e) => e.startsWith("sleep"))).toHaveLength(2);
    expect(t.events.at(-1)).toBe("start without wait status");
  });

  it("does not start the heart when stopped while waiting", async () => {
    const t = waiting();
    const r = await boot(
      { home: join(t.volumes, "borosEnv", "boros-home"), devRoot: join(t.root, "Dev") },
      { ...t.deps, stopped: () => t.events.some((e) => e.startsWith("sleep")) },
    );
    expect(r).toBe(false);
    expect(t.events.some((e) => e.startsWith("start"))).toBe(false);
  });
});
