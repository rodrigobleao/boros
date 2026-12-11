import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { HeadCheckouts } from "./head-checkout";

/** A checkout of a bare origin, and a way to move origin's main from another clone. */
function checkout() {
  const root = tempDir("head-checkout");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const code = join(root, "code");
  mkdirSync(seed);
  const identity = (dir: string) => {
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@t");
  };
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(seed, "init", "-q", "-b", "main");
  identity(seed);
  git(seed, "commit", "-qm", "init", "--allow-empty");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  git(root, "clone", "-q", origin, code);
  identity(code);
  let commits = 0;
  const advance = () => {
    commits += 1;
    writeFileSync(join(seed, `new-${commits}.txt`), "new\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", `new ${commits}`);
    git(seed, "push", "-q", "origin", "main");
  };
  return { code, origin, advance };
}

const sync = async (heads: HeadCheckouts, path: string) => {
  await heads.sync("s1", [{ name: "web", path }], { fetch: true });
  return heads.take("s1");
};

describe("HeadCheckouts", () => {
  it("tells nothing about a checkout it brought up to date", async () => {
    const t = checkout();
    t.advance();
    expect(await sync(new HeadCheckouts(), t.code)).toEqual([]);
  });

  it("tells a checkout left behind once, also after origin moves again", async () => {
    const t = checkout();
    const heads = new HeadCheckouts();
    git(t.code, "switch", "-qc", "mine");
    t.advance();
    expect(await sync(heads, t.code)).toEqual([
      `web (${t.code}): it is on mine, not main; 1 commit behind origin/main`,
    ]);
    t.advance();
    expect(await sync(heads, t.code)).toEqual([]);
  });

  it("tells it again when it gets stuck after having been current", async () => {
    const t = checkout();
    const heads = new HeadCheckouts();
    writeFileSync(join(t.code, "draft.txt"), "mine\n");
    expect(await sync(heads, t.code)).toHaveLength(1);
    git(t.code, "clean", "-qfd");
    expect(await sync(heads, t.code)).toEqual([]);
    writeFileSync(join(t.code, "draft.txt"), "mine\n");
    expect(await sync(heads, t.code)).toHaveLength(1);
  });

  it("says the count may be low when a stuck checkout could not be fetched", async () => {
    const t = checkout();
    git(t.code, "switch", "-qc", "mine");
    git(t.code, "remote", "set-url", "origin", `${t.origin}-gone`);
    const [line] = await sync(new HeadCheckouts(), t.code);
    expect(line).toContain("0 commits behind origin/main as last fetched (fetching failed)");
  });

  it("tells a failed fetch", async () => {
    const t = checkout();
    git(t.code, "remote", "set-url", "origin", `${t.origin}-gone`);
    const [line] = await sync(new HeadCheckouts(), t.code);
    expect(line).toContain("origin could not be fetched");
  });
});
