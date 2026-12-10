import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db, SCHEMA_FLOOR_KEY } from "../db/database";
import { deployGuard, MAX_BOOT_ATTEMPTS } from "./deploy-guard";
import { blockedReleases, blockRelease } from "./release-checkout";
import { failedBoots, MIGRATIONS_DIR, rollbackTarget, takeHeld } from "./rollback";
import { DEPLOY_FILE, type DeployRecord } from "./updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

/** A release checkout with tags; each tag's tree lists migrations 0001… up to its own number. */
function world(releases: Array<{ tag: string; migrations: number }>) {
  const root = tempDir("rollback");
  const repo = join(root, "release");
  const home = join(root, "home");
  mkdirSync(join(repo, MIGRATIONS_DIR), { recursive: true });
  mkdirSync(home);
  git(repo, "init", "-q", "-b", "main");
  const commits = new Map<string, string>();
  for (const r of releases) {
    for (let n = 1; n <= r.migrations; n++)
      writeFileSync(join(repo, MIGRATIONS_DIR, `${String(n).padStart(4, "0")}-m.ts`), `// ${n}\n`);
    writeFileSync(join(repo, "version.txt"), r.tag);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", r.tag);
    git(repo, "tag", r.tag);
    commits.set(r.tag, git(repo, "rev-parse", "HEAD"));
  }
  const dbFile = join(home, "state.db");
  const floor = (version: number | null) => {
    const db = new Db(dbFile);
    if (version !== null) db.kvSet(SCHEMA_FLOOR_KEY, String(version));
    db.close();
  };
  const sha = (tag: string) => commits.get(tag) ?? "";
  return { repo, home, dbFile, floor, sha };
}

describe("where a failed release rolls back to (HEART-110)", () => {
  it("goes back to the release that ran before", () => {
    const w = world([
      { tag: "v0.3.0", migrations: 1 },
      { tag: "v0.3.5", migrations: 2 },
      { tag: "v0.3.6", migrations: 3 },
    ]);
    w.floor(null);
    expect(rollbackTarget({ ...w, repoDir: w.repo, failing: "v0.3.6", from: w.sha("v0.3.5") })).toMatchObject(
      {
        ref: w.sha("v0.3.5"),
      },
    );
  });

  it("goes back to the newest stable release after two consecutive failing dailies", () => {
    const w = world([
      { tag: "v0.3.0", migrations: 1 },
      { tag: "v0.3.4", migrations: 1 },
      { tag: "v0.3.5", migrations: 2 },
      { tag: "v0.3.6", migrations: 3 },
    ]);
    w.floor(null);
    blockRelease(w.home, "v0.3.5");
    expect(rollbackTarget({ ...w, repoDir: w.repo, failing: "v0.3.6", from: w.sha("v0.3.4") })).toMatchObject(
      {
        ref: "v0.3.0",
      },
    );
  });

  it("never goes to a release older than the schema floor of a breaking migration", () => {
    const w = world([
      { tag: "v0.3.0", migrations: 1 },
      { tag: "v0.3.4", migrations: 2 },
      { tag: "v0.3.5", migrations: 2 },
      { tag: "v0.3.6", migrations: 3 },
    ]);
    // Migration 2 (in v0.3.4) was breaking: v0.3.0 cannot run on the database.
    w.floor(2);
    blockRelease(w.home, "v0.3.5");
    expect(rollbackTarget({ ...w, repoDir: w.repo, failing: "v0.3.6", from: w.sha("v0.3.5") })).toMatchObject(
      {
        ref: w.sha("v0.3.5"),
      },
    );
  });

  it("holds the failing release when it brought the breaking migration itself", () => {
    const w = world([
      { tag: "v0.3.0", migrations: 1 },
      { tag: "v0.3.5", migrations: 1 },
      { tag: "v0.3.6", migrations: 2 },
    ]);
    w.floor(2);
    expect(rollbackTarget({ ...w, repoDir: w.repo, failing: "v0.3.6", from: w.sha("v0.3.5") })).toMatchObject(
      {
        held: expect.stringContaining("stays on v0.3.6"),
      },
    );
  });
});

describe("the deploy guard with release rules", () => {
  const record = (w: ReturnType<typeof world>, from: string, toTag: string): void => {
    const r: DeployRecord = {
      from: w.sha(from),
      to: w.sha(toTag),
      at: "then",
      attempts: 0,
      channel: "release",
      fromTag: from,
      toTag,
    };
    writeFileSync(join(w.home, DEPLOY_FILE), JSON.stringify(r));
  };
  const boot = (w: ReturnType<typeof world>, logs: string[]) =>
    deployGuard(w.home, w.repo, (m) => logs.push(m), { prepare: () => {} });

  it("records a boot that did not become healthy, so the release is never promoted", () => {
    const w = world([
      { tag: "v0.3.5", migrations: 1 },
      { tag: "v0.3.6", migrations: 1 },
    ]);
    record(w, "v0.3.5", "v0.3.6");
    boot(w, []);
    expect(failedBoots(w.home)).toEqual([]);
    boot(w, []);
    expect(failedBoots(w.home)).toEqual(["v0.3.6"]);
  });

  it("rolls back to the newest stable after two consecutive failing dailies", () => {
    const w = world([
      { tag: "v0.3.0", migrations: 1 },
      { tag: "v0.3.4", migrations: 1 },
      { tag: "v0.3.5", migrations: 1 },
      { tag: "v0.3.6", migrations: 1 },
    ]);
    w.floor(null);
    blockRelease(w.home, "v0.3.5");
    git(w.repo, "checkout", "-q", "--detach", "v0.3.6");
    record(w, "v0.3.4", "v0.3.6");
    const logs: string[] = [];
    for (let i = 0; i < MAX_BOOT_ATTEMPTS; i++) expect(boot(w, logs)).toBe(false);
    expect(boot(w, logs)).toBe(true);
    expect(git(w.repo, "rev-parse", "HEAD")).toBe(w.sha("v0.3.0"));
    expect(blockedReleases(w.home)).toEqual(["v0.3.5", "v0.3.6"]);
    expect(logs.at(-1)).toContain("back to the stable v0.3.0");
  });

  it("stays on the failing release with no release the database allows, and leaves the heart a notice", () => {
    const w = world([
      { tag: "v0.3.5", migrations: 1 },
      { tag: "v0.3.6", migrations: 2 },
    ]);
    w.floor(2);
    git(w.repo, "checkout", "-q", "--detach", "v0.3.6");
    record(w, "v0.3.5", "v0.3.6");
    const logs: string[] = [];
    for (let i = 0; i <= MAX_BOOT_ATTEMPTS; i++) expect(boot(w, logs)).toBe(false);
    expect(git(w.repo, "rev-parse", "HEAD")).toBe(w.sha("v0.3.6"));
    expect(existsSync(join(w.home, DEPLOY_FILE))).toBe(false);
    expect(blockedReleases(w.home)).toEqual([]);
    expect(takeHeld(w.home)).toMatchObject({ tag: "v0.3.6", why: expect.stringContaining("migration 2") });
    expect(takeHeld(w.home)).toBeNull();
    expect(readFileSync(join(w.home, "release-health.json"), "utf8")).toContain("v0.3.6");
  });
});
