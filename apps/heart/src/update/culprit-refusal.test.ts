import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { type Refusal, Updater } from "./updater";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** boros's checkout cloned from a bare origin, with a merged card on origin that does not load. */
function checkout() {
  const root = tempDir("culprit-refusal");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.name", "t");
  git(seed, "config", "user.email", "t@t");
  writeFileSync(join(seed, "a.txt"), "1\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "chore: init");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  const repo = join(root, "boros");
  git(root, "clone", "-q", origin, repo);
  const from = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(seed, "a.txt"), "2\n");
  git(seed, "commit", "-qam", "feat(HEART-7): a change that does not load (#1)");
  git(seed, "push", "-q", "origin", "main");
  const home = join(root, "home");
  mkdirSync(home);
  return { repo, home, from, to: git(seed, "rev-parse", "HEAD") };
}

/** An updater whose new code never loads; `take` answers whether the culprit service takes the refusal. */
function refusing(take: (r: Refusal) => boolean) {
  const c = checkout();
  const notes: string[] = [];
  const kv = new Map<string, string>();
  const u = new Updater({
    repoDir: c.repo,
    home: c.home,
    busy: () => false,
    notify: (_e, title, body) => notes.push(`${title}: ${body}`),
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => kv.set(k, v),
    restart: () => {},
    smoke: async () => ({ ok: false, output: "SyntaxError: Unexpected token ;\n    at src/heart.ts:3:7" }),
    install: async () => ({ ok: true, output: "" }),
    build: async () => ({ ok: true, output: "" }),
    checkEveryMs: 0,
    fetchEveryMs: 0,
  });
  u.handRefusals(take);
  u.merged({ slug: "boros", name: "boros", repos: [{ name: "boros", path: c.repo, github: "me/boros" }] });
  return { c, u, notes, kv };
}

describe("a refused release handed to the culprit (HEART-96)", () => {
  it("sends no notification of its own when the culprit service takes the release it refused for good", async () => {
    const taken: Refusal[] = [];
    const t = refusing((r) => {
      taken.push(r);
      return true;
    });
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.notes).toEqual([]);
    expect(taken).toEqual([
      {
        from: t.c.from,
        to: t.c.to,
        name: t.c.to.slice(0, 7),
        step: expect.stringContaining("the new heart does not load"),
        log: "SyntaxError: Unexpected token ;\n    at src/heart.ts:3:7",
      },
    ]);
    // Refused for good all the same: it is not tried again.
    expect(t.kv.get("update.blocked")).toBe(t.c.to);
  });

  it("still tells the user itself when nothing takes the refused release", async () => {
    const t = refusing(() => false);
    expect(await t.u.maybeUpdate()).toBe("failed");
    expect(t.notes).toHaveLength(1);
    expect(t.notes[0]).toContain("does not load");
  });
});
