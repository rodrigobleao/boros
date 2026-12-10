import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import type { ReleaseHost } from "../release/host";

afterEach(stopHeart);

/** A heart that runs boros from its release checkout, long before the daily release time. */
function releaseHeart() {
  const root = tempDir("update-urgency");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  writeFileSync(join(seed, "README.md"), "# boros\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "init");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  const repo = join(root, "boros");
  git(root, "clone", "-q", origin, repo);
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");

  const env = setup(
    {
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    },
    undefined,
    {
      repoDir: repo,
      now: () => new Date(2026, 11, 9, 8, 0),
      // Never reached: nothing is released in this test, it only watches what is made due.
      release: { host: {} as ReleaseHost },
    },
  );
  env.heart.updater.onRelease = () => true;
  env.heart.projects.upsert({
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: repo, github: "me/boros" }],
  });
  const project = env.heart.projects.get("boros");
  let patches = 0;
  const releases = env.heart.releases;
  if (!releases) throw new Error("the heart has no release service");
  releases.patchDue = () => {
    patches++;
  };
  const add = (id: string, extra: Partial<Card>) =>
    env.backend.createCard(
      project,
      Card.parse({
        ...newCard(id, { repo: "boros", writeScope: ["notes/**"], ...extra }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
  const status = (id: string) => env.backend.cards.get(`boros/${id}`)?.status;
  return { ...env, add, status, patches: () => patches };
}

describe("an urgent merge on the release checkout (FIX-128)", { timeout: 60_000 }, () => {
  it("makes a patch release due at once for a critical card that is not a fix", async () => {
    const t = releaseHeart();
    await t.add("BOR-1", { type: "feat", priorityCritical: true });
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "done");
    await t.heart.idle();
    expect(t.status("BOR-1")).toBe("done");
    expect(t.patches()).toBe(1);
  });
});
