import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

/** A heart whose project has an origin that moved after the checkout was made. */
function movedOrigin() {
  const heard: string[] = [];
  const seen: boolean[] = [];
  const env = setup({
    respond: (opts, text) => {
      heard.push(text);
      seen.push(existsSync(join(opts.cwd, "new.txt")));
      return "ok";
    },
  });
  const origin = join(env.root, "origin.git");
  git(env.root, "init", "-q", "--bare", "-b", "main", origin);
  git(env.code, "remote", "add", "origin", origin);
  git(env.code, "push", "-qu", "origin", "main");
  const other = join(env.root, "other");
  git(env.root, "clone", "-q", origin, other);
  writeFileSync(join(other, "new.txt"), "new\n");
  git(other, "add", "-A");
  git(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "new file");
  git(other, "push", "-q", "origin", "main");
  return { ...env, heard, seen };
}

const FACT = "Checkouts boros left untouched";

describe("the checkout a head reads (FIX-212)", () => {
  it("holds origin's new file on the turn after main moved", async () => {
    const t = movedOrigin();
    await t.heart.chat(t.heart.head("app").id, "look");
    expect(t.seen).toEqual([true]);
    expect(t.heard[0]).not.toContain(FACT);
  });

  it("is brought up to date before a turn the heart starts", async () => {
    const t = movedOrigin();
    await t.heart.headTurn(t.heart.head("app"), "look", "heart");
    expect(t.seen).toEqual([true]);
  });

  it("is brought up to date for the global head too", async () => {
    const t = movedOrigin();
    await t.heart.chat(t.heart.head(null).id, "look");
    expect(existsSync(join(t.code, "new.txt"))).toBe(true);
  });

  it("is left untouched with local changes, and the head is told once", async () => {
    const t = movedOrigin();
    writeFileSync(join(t.code, "README.md"), "mine\n");
    const before = git(t.code, "rev-parse", "HEAD");
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "look");
    await t.heart.chat(head.id, "again");

    expect(git(t.code, "rev-parse", "HEAD")).toBe(before);
    expect(readFileSync(join(t.code, "README.md"), "utf8")).toBe("mine\n");
    expect(t.heard[0]).toContain(FACT);
    expect(t.heard[0]).toContain("it has uncommitted changes; 1 commit behind origin/main");
    expect(t.heard[1]).not.toContain(FACT);
  });

  it("is left on another branch, and the head is told once", async () => {
    const t = movedOrigin();
    git(t.code, "switch", "-qc", "mine");
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "look");
    await t.heart.chat(head.id, "again");

    expect(git(t.code, "branch", "--show-current").trim()).toBe("mine");
    expect(t.seen).toEqual([false, false]);
    expect(t.heard[0]).toContain("it is on mine, not main; 1 commit behind origin/main");
    expect(t.heard[1]).not.toContain(FACT);
  });
});
