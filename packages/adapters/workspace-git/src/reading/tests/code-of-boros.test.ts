import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describeCodeOfBoros } from "@boros/application/testing";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import { watchingGit } from "../../testing/index.ts";
import { CheckoutOfBoros } from "../code-of-boros.ts";

const root = mkdtempSync(join(tmpdir(), "boros-code-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function emptyCheckout(checkout: string): void {
  for (const name of readdirSync(checkout).filter((each) => each !== ".git")) {
    rmSync(join(checkout, name), { recursive: true });
  }
}

async function makeCheckout() {
  const checkout = mkdtempSync(join(root, "checkout-"));
  await gitOutput(checkout, ["init", "--quiet"]);
  let commits = 0;
  const commit = async (files: Readonly<Record<string, string>>, parent?: CommitId): Promise<CommitId> => {
    if (parent !== undefined) await gitOutput(checkout, ["checkout", "--quiet", "--detach", parent]);
    emptyCheckout(checkout);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(checkout, path)), { recursive: true });
      writeFileSync(join(checkout, path), content);
    }
    await gitOutput(checkout, ["add", "--all"]);
    await gitOutput(checkout, ["commit", "--quiet", "--allow-empty", "--message", `Version ${++commits}`]);
    return CommitIdSchema.parse(await gitOutput(checkout, ["rev-parse", "HEAD"]));
  };
  return { checkout, commit };
}

describeCodeOfBoros("the checkout that boros runs from", async () => {
  const { checkout, commit } = await makeCheckout();
  return {
    code: new CheckoutOfBoros(checkout),
    codeOutsideCheckout: new CheckoutOfBoros(mkdtempSync(join(root, "plain-"))),
    commit,
    breakReading: () => writeFileSync(join(checkout, ".git", "config"), "[no section\n"),
  };
});

describe("the checkout that boros runs from", () => {
  it("answers the paths from the root of the repository when it is asked from a folder inside it", async () => {
    const { checkout, commit } = await makeCheckout();
    const stop = await commit({ "packages/cli/main.ts": "one\n", "AGENTS.md": "a map\n" });
    const running = await commit({ "packages/cli/main.ts": "two\n", "AGENTS.md": "another\n" }, stop);
    const inside = new CheckoutOfBoros(join(checkout, "packages", "cli"));

    expect(await inside.pathsChangedInBoros(stop, running)).toStrictEqual({
      kind: "told",
      paths: ["AGENTS.md", "packages/cli/main.ts"],
    });
  });

  it("cannot tell when boros runs from no checkout, also where git speaks another language", async () => {
    const { commit } = await makeCheckout();
    const stop = await commit({ "AGENTS.md": "a map\n" });
    const before = `[ "$LC_ALL" = C ] || { echo 'fatal: words of another language' >&2; exit 128; }`;
    const takeAway = watchingGit(mkdtempSync(join(root, "bin-")), { before });
    try {
      const outside = new CheckoutOfBoros(mkdtempSync(join(root, "plain-")));
      expect(await outside.pathsChangedInBoros(stop, stop)).toStrictEqual({ kind: "cannot_tell" });
    } finally {
      takeAway();
    }
  });

  it.each([
    "fatal: not a git repository: /gone/.git/worktrees/boros",
    "fatal: cannot open the git repository (or any part of it)",
  ])(
    "fails, and does not take it for no checkout, when git fails with words close to the ones it has for that: %s",
    async (words) => {
      const { checkout, commit } = await makeCheckout();
      const stop = await commit({ "AGENTS.md": "a map\n" });
      const before = `echo '${words}' >&2; exit 128`;
      const takeAway = watchingGit(mkdtempSync(join(root, "bin-")), { before });
      try {
        const asked = new CheckoutOfBoros(checkout).pathsChangedInBoros(stop, stop);
        await expect(asked).rejects.toThrow(`git cat-file -e ${stop} failed in ${checkout}: ${words}`);
      } finally {
        takeAway();
      }
    },
  );

  it.each(["cat-file", "merge-base", "diff"])(
    "fails with what git said when git fails at one of its questions: %s",
    async (question) => {
      const { checkout, commit } = await makeCheckout();
      const stop = await commit({ "AGENTS.md": "a map\n" });
      const running = await commit({ "AGENTS.md": "another\n" }, stop);
      const before = `case "$*" in *${question}*) echo 'fatal: the disk is gone' >&2; exit 128;; esac`;
      const takeAway = watchingGit(mkdtempSync(join(root, "bin-")), { before });
      try {
        const asked = new CheckoutOfBoros(checkout).pathsChangedInBoros(stop, running);
        await expect(asked).rejects.toThrow(
          new RegExp(`^git ${question} .*${stop}.* failed in ${checkout}: fatal: the disk is gone$`),
        );
      } finally {
        takeAway();
      }
    },
  );
});
