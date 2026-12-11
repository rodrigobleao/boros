import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { deployGuard, MAX_BOOT_ATTEMPTS } from "../update/deploy-guard";

afterEach(stopHeart);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A release checkout with v0.4.1 (what ran before) and v0.4.2 (the update), on v0.4.2. */
function releaseCheckout(): { dir: string; previous: string; next: string } {
  const dir = tempDir("boot-probe-release");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@t");
  git(dir, "commit", "-q", "--allow-empty", "-m", "one");
  git(dir, "tag", "v0.4.1");
  const previous = git(dir, "rev-parse", "HEAD");
  git(dir, "commit", "-q", "--allow-empty", "-m", "two");
  git(dir, "tag", "v0.4.2");
  return { dir, previous, next: git(dir, "rev-parse", "HEAD") };
}

/** A heart that just booted into v0.4.2 after a self-update; `restarts` counts the restarts it asked for. */
function updated(extra: { listFails?: () => boolean } = {}) {
  let restarts = 0;
  const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, {
    update: {
      restart: () => {
        restarts += 1;
      },
    },
  });
  const release = releaseCheckout();
  mkdirSync(t.paths.home, { recursive: true });
  const deployFile = join(t.paths.home, "deploy.json");
  writeFileSync(
    deployFile,
    JSON.stringify({
      from: release.previous,
      to: release.next,
      at: new Date().toISOString(),
      attempts: 1,
      channel: "release",
      fromTag: "v0.4.1",
      toTag: "v0.4.2",
    }),
  );
  const listed: string[] = [];
  const list = t.backend.listCards.bind(t.backend);
  t.backend.listCards = async (project: Project) => {
    listed.push(project.slug);
    if (extra.listFails?.()) throw new Error("the card list answered garbage");
    return list(project);
  };
  let doctorRan = false;
  const doctor = async () => {
    doctorRan = true;
    return { ok: true, output: "" };
  };
  return {
    ...t,
    release,
    deployFile,
    listed,
    doctor,
    doctorRan: () => doctorRan,
    restarts: () => restarts,
    titles: () => t.heart.notifier.list().map((n) => n.title),
  };
}

describe("a new release proves it can read and write the board (HEART-154)", () => {
  it("is healthy only after each project's round trip and a full tick", async () => {
    const t = updated();
    t.heart.start(60_000);
    t.heart.afterBoot(t.doctor, { healthyAfterMs: 0, burstWindowMs: 0, probeRetryMs: 1 });

    await until(() => !existsSync(t.deployFile) && t.doctorRan(), 20_000);
    expect(existsSync(t.deployFile)).toBe(false);
    expect(t.listed).toContain("app");
    expect(t.heart.lastTickAt).not.toBeNull();
    expect(t.restarts()).toBe(0);
    await until(() => t.titles().includes("boros updated itself"), 5_000);
    expect(t.titles()).toContain("boros updated itself");
  });

  it("rolls back to the previous tag through the deploy guard when the probe fails, with one notification", async () => {
    const t = updated({ listFails: () => true });
    t.heart.start(60_000);
    t.heart.afterBoot(t.doctor, { healthyAfterMs: 0, burstWindowMs: 0, probeRetryMs: 1 });

    await until(() => t.restarts() === 1, 20_000);
    expect(t.restarts()).toBe(1);
    const record = JSON.parse(readFileSync(t.deployFile, "utf8"));
    expect(record.attempts).toBe(MAX_BOOT_ATTEMPTS);
    expect(record.reason).toContain("the card list answered garbage");
    expect(t.titles()).not.toContain("boros rolled back an update");
    expect(t.doctorRan()).toBe(false);

    // The next boot: the existing deploy guard goes back to v0.4.1 and blocks v0.4.2.
    const logs: string[] = [];
    expect(deployGuard(t.paths.home, t.release.dir, (m) => logs.push(m), { prepare: () => {} })).toBe(true);
    expect(git(t.release.dir, "rev-parse", "HEAD")).toBe(t.release.previous);
    expect(JSON.parse(readFileSync(join(t.paths.home, "release-blocked.json"), "utf8"))).toContain("v0.4.2");

    // The rolled-back heart tells it once.
    t.heart.afterBoot(t.doctor);
    t.heart.afterBoot(t.doctor);
    await until(() => t.titles().includes("boros rolled back an update"), 5_000);
    const told = t.heart.notifier.list().filter((n) => n.title === "boros rolled back an update");
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain("v0.4.2 failed its boot probe");
    expect(told[0]?.body).toContain(`back on ${t.release.previous.slice(0, 7)}`);
  });

  it("rolls back on a burst of identical heart.problem right after the update", async () => {
    const t = updated();
    t.heart.start(60_000);
    t.heart.afterBoot(t.doctor, {
      healthyAfterMs: 60_000,
      burstWindowMs: 60_000,
      burstSize: 3,
      probeRetryMs: 1,
    });
    // Different problems are no burst.
    t.heart.notify("heart.problem", "Problem in tick", "first");
    t.heart.notify("heart.problem", "Problem in tick", "second");
    t.heart.notify("heart.problem", "Problem in merge", "first");
    for (let i = 0; i < 3; i++) t.heart.notify("heart.problem", "Problem in tick", "the same failure");

    await until(() => t.restarts() === 1, 20_000);
    expect(t.restarts()).toBe(1);
    const record = JSON.parse(readFileSync(t.deployFile, "utf8"));
    expect(record.attempts).toBe(MAX_BOOT_ATTEMPTS);
    expect(record.reason).toContain("sent the same heart.problem 3 times");
    expect(record.reason).toContain("the same failure");
  });

  it("does not count a few different problems as a burst", async () => {
    const t = updated();
    t.heart.start(60_000);
    t.heart.afterBoot(t.doctor, { healthyAfterMs: 300, burstWindowMs: 300, burstSize: 3, probeRetryMs: 1 });
    t.heart.notify("heart.problem", "Problem in tick", "first");
    t.heart.notify("heart.problem", "Problem in tick", "second");
    t.heart.notify("heart.problem", "Problem in tick", "first");

    await until(() => !existsSync(t.deployFile), 20_000);
    expect(existsSync(t.deployFile)).toBe(false);
    expect(t.restarts()).toBe(0);
  });
});
