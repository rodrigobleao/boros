import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import type { SweepOutcome } from "../sessions/protocol";
import { type Commit, itemRef } from "./outcome";

/**
 * A sandboxed fang can read the diff but cannot lock the linked worktree's index.
 * Accept only numbers into our own diff. Build cumulative trees against the same
 * base in a private index so two items can edit different lines of one file.
 */
export async function commitHunks(
  cwd: string,
  outcomes: SweepOutcome[],
  allowed: Set<number>,
  inScope: (path: string) => boolean,
  blockedTip?: string,
): Promise<Commit[]> {
  const requests = outcomes.filter((o) => o.outcome === "done" && o.hunks);
  if (!requests.length) return [];
  const dir = await mkdtemp(join(tmpdir(), "boros-sweep-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    const git = async (args: string[], input?: string) =>
      (await execa("git", args, { cwd, env, input, stripFinalNewline: false, encoding: "utf8" })).stdout;
    const tip = (await git(["rev-parse", "HEAD"])).trim();
    const base = blockedTip === tip ? (await git(["rev-parse", "HEAD^"])).trim() : tip;
    await git(["read-tree", base]);
    await execa("git", ["diff", "--cached", "--quiet", tip], { cwd });
    const paths = (await git(["diff", "--name-only", "--no-renames", "-z", base]))
      .split("\0")
      .filter(Boolean);
    if (!paths.length || !paths.every(inScope)) throw new Error("Missing or out-of-scope sweep edits");
    const diff = await git([
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "-U0",
      base,
    ]);
    let count = 0;
    const files = diff.split(/(?=^diff --git )/m).map((file) => {
      const [header, ...parts] = file.split(/(?=^@@ )/m);
      if (!header || !parts.length || !/^index \w+\.\.\w+ 100(644|755)$/m.test(header))
        throw new Error("Only existing regular text files support sweep hunks");
      return { header, parts: parts.map((text) => ({ id: ++count, text })) };
    });
    const seen = new Set<number>();
    const ids = new Set<number>();
    const commits: Commit[] = [];
    // Preserve a previous blocked run's checkpoint in history while splitting its edits.
    let parent = tip;
    if (base !== tip) {
      const tree = (await git(["write-tree"])).trim();
      parent = (
        await git([
          "commit-tree",
          tree,
          "-p",
          tip,
          "-m",
          "chore: prepare blocked sweep edits for individual commits",
        ])
      ).trim();
    }
    for (const { item, hunks } of requests) {
      if (!allowed.has(item) || ids.has(item) || !hunks?.length) throw new Error("Unexpected sweep item");
      ids.add(item);
      for (const id of hunks) {
        if (id < 1 || id > count || seen.has(id)) throw new Error("Invalid or repeated sweep hunk");
        seen.add(id);
      }
      const patch = files
        .map(({ header, parts }) => {
          const body = parts
            .filter((p) => seen.has(p.id))
            .map((p) => p.text)
            .join("");
          return body ? header + body : "";
        })
        .join("");
      await git(["read-tree", base]);
      await git(["apply", "--cached", "--unidiff-zero", "--whitespace=nowarn", "-"], patch);
      const tree = (await git(["write-tree"])).trim();
      const subject = `fix: address ${itemRef(item)}`;
      parent = (await git(["commit-tree", tree, "-p", parent, "-m", subject])).trim();
      commits.unshift({ sha: parent, subject });
    }
    if (seen.size !== count) throw new Error("Unassigned sweep hunks");
    await git(["diff", "--quiet", parent]);
    // Publish only the complete verified chain, and only if HEAD has not moved.
    await execa("git", ["update-ref", "HEAD", parent, tip], { cwd });
    await execa("git", ["read-tree", parent], { cwd });
    return commits;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
