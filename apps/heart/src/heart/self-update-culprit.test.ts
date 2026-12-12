import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { CULPRIT_DETECTOR } from "../update/culprit";
import { checkRefused, culprits, SEEN_BLOCKED, watchCulprits } from "./self-update-culprit";

afterEach(stopHeart);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** boros's checkout with an origin: the release that ran before, then HEART-7 merged, then the broken release. */
function borosCheckout() {
  const root = tempDir("culprit-heart");
  const origin = join(root, "origin.git");
  const repo = join(root, "boros");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "pipe" });
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");
  git(repo, "checkout", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# boros\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "chore: init");
  const good = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "broken.ts"), "export const x = ;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "feat(HEART-7): a change that breaks the boot (#1)");
  const bad = git(repo, "rev-parse", "HEAD");
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  return { repo, good, bad };
}

/** A heart with boros's own project, whose card HEART-7 merged into the release that broke. */
async function borosHeart() {
  const checkout = borosCheckout();
  const t = setup({ respond: () => report("done", { lessons: [] }) }, undefined, { repoDir: checkout.repo });
  const project: Project = {
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: checkout.repo, github: "me/boros" }],
  };
  t.heart.projects.upsert(project);
  await t.backend.createCard(
    project,
    Card.parse({
      ...newCard("HEART-7", { repo: "boros" }),
      project: "boros",
      status: "done",
      createdAt: "2026-12-12T00:00:00.000Z",
    }),
  );
  await t.heart.cards(project);
  return { t, project, ...checkout };
}

describe("self-update culprit in the heart (HEART-96)", () => {
  it("tells a rolled-back release in one incident and one passive notification, in the digest, with no user action", async () => {
    const h = await borosHeart();
    mkdirSync(h.t.paths.home, { recursive: true });
    writeFileSync(
      join(h.t.paths.home, "deploy.json"),
      JSON.stringify({
        from: h.good,
        to: h.bad,
        at: new Date().toISOString(),
        attempts: 3,
        rolledBack: true,
        channel: "release",
        fromTag: "v0.4.1",
        toTag: "v0.4.2",
        reason: "failed its boot probe: boros: listing its cards: the card list answered garbage",
      }),
    );
    h.t.heart.afterBoot(async () => ({ ok: true, output: "" }));
    await culprits(h.t.heart).idle();
    await h.t.heart.idle();

    const told = h.t.heart.notifier.list().filter((n) => n.event === "heart.problem");
    expect(told.map((n) => [n.title, n.level])).toEqual([
      ["boros rolled back v0.4.2 and reverted HEART-7", "passive"],
    ]);
    expect(told[0]?.body).toMatch(/^HEART-7 will run again from main/);
    expect(told[0]?.body).toContain("revert memory://pr/");
    const incidents = h.t.heart.incidents.open().filter((i) => i.detector === CULPRIT_DETECTOR);
    expect(incidents.map((i) => [i.key, i.card])).toEqual([[h.bad, "HEART-7"]]);
    const digest = h.t.db.all<{ title: string }>(
      "SELECT title FROM digest_items WHERE project = 'boros' AND ref LIKE 'incident:%'",
    );
    expect(digest.map((d) => d.title)).toEqual([
      `Incident ${incidents[0]?.id} open: boros rolled back v0.4.2 and reverted HEART-7`,
    ]);
    // The revert merged without a review, and the card waits in Ready to run again from main.
    expect(h.t.backend.prs.map((p) => [p.card, p.merged])).toEqual([["HEART-7", true]]);
    expect(h.t.fake.sessions.filter((s) => s.level === "investigator")).toEqual([]);
    expect(h.t.heart.cachedCard("boros", "HEART-7")?.status).toBe("ready");
    expect(h.t.heart.recovery.get("boros", "HEART-7")?.cause).toBe("broke_self_update");
  });

  it("takes a release the updater refused for good because it did not load, but never one refused before it looked", async () => {
    const h = await borosHeart();
    h.t.db.kvSet("update.blocked", "0".repeat(40));
    watchCulprits(h.t.heart);
    expect(h.t.db.kvGet(SEEN_BLOCKED)).toBe("0".repeat(40));
    await checkRefused(h.t.heart);
    expect(culprits(h.t.heart).known("0".repeat(40))).toBe(false);

    // The updater refuses the next release: the heart runs the commit before it.
    git(h.repo, "reset", "-q", "--hard", h.good);
    h.t.heart.notify(
      "heart.problem",
      "boros did not update itself",
      `the new heart does not load: SyntaxError: Unexpected token. boros keeps running ${h.good.slice(0, 7)}; ${h.bad.slice(0, 7)} is not retried. Start a rescue to fix it.`,
    );
    h.t.db.kvSet("update.blocked", h.bad);
    await checkRefused(h.t.heart);
    await culprits(h.t.heart).idle();
    await h.t.heart.idle();
    const stop = h.t.backend.comments.find((c) => c.body.startsWith("### boros stopped this card"));
    expect(stop?.body).toContain(
      "**Failing step:** the new heart does not load: SyntaxError: Unexpected token",
    );
    expect(h.t.heart.cachedCard("boros", "HEART-7")?.status).toBe("ready");
  });
});
