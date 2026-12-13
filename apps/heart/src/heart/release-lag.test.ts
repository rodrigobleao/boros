import { join } from "node:path";
import { NOTIFICATION_KIND_OF, type Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { MemoryIncidentIssues } from "../incidents";
import { createApp } from "../server/app";
import { type ReleaseLag, recordBlocked } from "../update/updater";
import {
  checkReleaseLag,
  lagAlarmDue,
  RELEASE_LAG_DETECTOR,
  RELEASE_LAG_MS,
  useLagIssues,
} from "./release-lag";

afterEach(stopHeart);

const HOUR = 60 * 60_000;

/** A heart on an injected clock whose updater reports `lag` and whether a drain is under way. */
function lagging(start: number) {
  let now = start;
  const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, {
    now: () => new Date(now),
  });
  const state: { lag: ReleaseLag | null; draining: boolean } = { lag: null, draining: false };
  Object.assign(t.heart.updater, {
    releaseLag: async () => state.lag,
    holding: () => state.draining,
  });
  // boros's own project, whose incident issues live in memory: the issue a FIX card becomes is the card on the board.
  const project: Project = {
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: tempDir("release-lag"), github: "me/boros" }],
  };
  t.heart.projects.upsert(project);
  const issues = new MemoryIncidentIssues((_issue, card) => void t.backend.createCard(project, card));
  useLagIssues(t.heart, () => issues);
  const incidents = () => t.heart.incidents.open().filter((i) => i.detector === RELEASE_LAG_DETECTOR);
  const alerts = () => t.heart.notifier.list().filter((n) => n.title.startsWith("boros is behind release"));
  return {
    t,
    project,
    issues,
    state,
    incidents,
    alerts,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("a heart left behind the newest release (HEART-159)", () => {
  it("opens one incident for the tag, whose issue becomes the FIX card, and alerts in Needs you once, after an hour outside a drain", async () => {
    const start = Date.parse("2026-12-12T10:00:00Z");
    const h = lagging(start);
    h.state.lag = { running: "v0.4.1", newest: "v0.4.2", since: start };

    await checkReleaseLag(h.t.heart);
    expect(h.incidents()).toEqual([]);

    h.advance(HOUR + 60_000);
    await checkReleaseLag(h.t.heart);
    expect(h.incidents()).toHaveLength(1);
    expect(h.incidents()[0]).toMatchObject({ key: "v0.4.2", project: "boros", state: "open", count: 1 });
    await h.t.heart.idle();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.alerts()).toHaveLength(1);
    expect(NOTIFICATION_KIND_OF[h.alerts()[0]?.event ?? "heart.problem"]).toBe("needs_you");
    // One issue on boros's repository, and it is the FIX card.
    expect(h.issues.issues).toHaveLength(1);
    expect(h.issues.issues[0]).toMatchObject({ repo: "me/boros", number: 1, closed: false });
    expect(h.issues.cards).toHaveLength(1);
    const fix = h.issues.cards[0];
    expect(fix?.issue).toEqual({ repo: "me/boros", number: 1, url: "https://github.com/me/boros/issues/1" });
    expect(fix?.card).toMatchObject({ type: "fix", project: "boros", issue: { number: 1 } });
    expect(fix?.card.title).toContain("v0.4.2");
    expect((await h.t.backend.listCards(h.project)).filter((c) => c.type === "fix")).toHaveLength(1);

    // Later checks, and a heart that restarted meanwhile (the kv remembers), never open or alert again.
    for (let i = 0; i < 3; i++) {
      h.advance(10 * 60_000);
      await checkReleaseLag(h.t.heart);
    }
    await h.t.heart.idle();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.t.heart.incidents.open().filter((i) => i.detector === RELEASE_LAG_DETECTOR)).toHaveLength(1);
    expect(h.incidents()[0]?.count).toBe(1);
    expect(h.alerts()).toHaveLength(1);
    expect(h.issues.issues).toHaveLength(1);
    expect(h.issues.cards).toHaveLength(1);
  });

  it("never alarms while a drain is under way", async () => {
    const start = Date.parse("2026-12-12T10:00:00Z");
    const h = lagging(start);
    h.state.lag = { running: "v0.4.1", newest: "v0.4.2", since: start };
    h.state.draining = true;
    h.advance(3 * HOUR);
    await checkReleaseLag(h.t.heart);
    expect(h.incidents()).toEqual([]);
  });

  it("lets the incident go quiet once the heart runs the tag", async () => {
    const start = Date.parse("2026-12-12T10:00:00Z");
    const h = lagging(start);
    h.state.lag = { running: "v0.4.1", newest: "v0.4.2", since: start };
    h.advance(2 * HOUR);
    await checkReleaseLag(h.t.heart);
    expect(h.incidents()[0]?.quietSince).toBeNull();
    h.state.lag = null;
    await checkReleaseLag(h.t.heart);
    expect(h.incidents()[0]?.quietSince).not.toBeNull();
  });

  it("is due only past the hour, outside a drain, once per tag", () => {
    const lag = { running: "v1.0.0", newest: "v1.0.1", since: 0 };
    expect(lagAlarmDue(lag, { now: RELEASE_LAG_MS, draining: false, alerted: null })).toBe(false);
    expect(lagAlarmDue(lag, { now: RELEASE_LAG_MS + 1, draining: false, alerted: null })).toBe(true);
    expect(lagAlarmDue(lag, { now: RELEASE_LAG_MS + 1, draining: true, alerted: null })).toBe(false);
    expect(lagAlarmDue(lag, { now: RELEASE_LAG_MS + 1, draining: false, alerted: "v1.0.1" })).toBe(false);
    expect(lagAlarmDue(null, { now: RELEASE_LAG_MS + 1, draining: false, alerted: null })).toBe(false);
  });
});

describe("a blocked update as a state (HEART-159)", () => {
  function blockedHeart() {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    recordBlocked((k, v) => t.heart.d.db.kvSet(k, v), {
      commit: "a".repeat(40),
      name: "v0.4.3",
      running: "v0.4.2",
      why: "pnpm install failed for v0.4.3: ERR_PNPM_X",
      at: new Date("2026-12-12T10:00:00Z"),
    });
    return t;
  }

  it("shows kv update.blocked in boros status", async () => {
    const t = blockedHeart();
    const status = await t.heart.rattleAll();
    expect(status).toContain(
      "Update blocked: v0.4.3 was refused (pnpm install failed for v0.4.3: ERR_PNPM_X); boros keeps running v0.4.2",
    );
  });

  it("shows kv update.blocked in /api/health", async () => {
    const t = blockedHeart();
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.code, "no-ui"),
      settingsRepo: t.code,
      authDisabled: true,
      cliToken: "a".repeat(64),
    });
    const res = await app.request("/api/health", { headers: { authorization: `Bearer ${"a".repeat(64)}` } });
    const body = (await res.json()) as { update: { state: string; blocked: unknown } };
    expect(body.update.blocked).toEqual({
      name: "v0.4.3",
      commit: "a".repeat(40),
      running: "v0.4.2",
      why: "pnpm install failed for v0.4.3: ERR_PNPM_X",
      since: "2026-12-12T10:00:00.000Z",
    });
  });

  it("shows no blocked update when none is recorded", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    expect((await t.heart.health()).update.blocked).toBeNull();
  });
});
