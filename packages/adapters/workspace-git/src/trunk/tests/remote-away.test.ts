import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgeGaveNoAnswer, ProjectConfigSchema } from "@boros/application";
import { CommitIdSchema, EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput } from "../../shared/git.ts";
import { commitAt, createRemote, createRepository, receivingWith, watchingGit } from "../../testing/index.ts";
import type { Retries } from "../rebase.ts";
import { followRemote } from "../remote.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remote-away-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ONE_TRY: Retries = { pausesMs: [], pause: async () => {} };
const PORT_WHERE_NOTHING_LISTENS = 1;
const ADDRESS_WITH_NO_SERVER = `127.0.0.1:${PORT_WHERE_NOTHING_LISTENS}/shop.git`;
const PUSH_LOSES_ITS_ANSWER =
  'case "$*" in *" push "*) echo "error: RPC failed; curl 56 Recv failure: Connection reset by peer" >&2; exit 1;; esac';

let cases = 0;
let folder: string;
let repository: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
});

const remoteAt = (url: string) => ({ url, branch: "main", credentials: undefined });

const failureOf = (order: Promise<unknown>): Promise<unknown> =>
  order.then(
    () => undefined,
    (failure: unknown) => failure,
  );

async function commitVerifiedHere(): Promise<string> {
  const commit = await gitOutput(repository, ["commit-tree", "main^{tree}", "-p", "main", "-m", "Ours"]);
  await gitOutput(repository, ["update-ref", "refs/heads/main", commit]);
  return commit;
}

describe.each(["https", "ssh"])("a remote at an %s address where nothing listens", (scheme) => {
  const url = `${scheme}://${ADDRESS_WITH_NO_SERVER}`;

  it("gave no answer to a read of its branch", async () => {
    const failure = await failureOf(followRemote(repository, "main", remoteAt(url), ONE_TRY));
    expect(failure).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(String(failure)).toMatch(
      /^Error: The branch main of the remote could not be read\. Git said: [\s\S]*connect to [\s\S]*port 1/,
    );
  });

  it("gave no answer to what a stream and the trunk offer to their checks", async () => {
    const project = ProjectConfigSchema.parse({
      id: "shop",
      organization: "acme",
      repository,
      remote: { url },
    });
    const workspaces = new GitWorkspaces(join(folder, "workspaces"));
    const trunk = CommitIdSchema.parse(await commitAt(repository, "main"));
    const offers = [
      workspaces.offer(project, StreamIdSchema.parse("stream-1"), trunk),
      workspaces.offerTrunk(project, trunk, EffectIdSchema.parse("round-2")),
    ];
    for (const failure of await Promise.all(offers.map(failureOf))) {
      expect(failure).toBeInstanceOf(ForgeGaveNoAnswer);
      expect(String(failure)).toMatch(/^Error: The remote did not take what .* offers to its checks\. Git/);
    }
  });
});

describe("the trunk of boros, when the remote does not take it", () => {
  it("had no answer when the connection broke, and finds at the next try that it was taken", async () => {
    const url = await createRemote(folder, repository);
    const ours = await commitVerifiedHere();
    const stopWatching = watchingGit(join(folder, "bin"), { after: PUSH_LOSES_ITS_ANSWER });
    try {
      const failure = await failureOf(followRemote(repository, "main", remoteAt(url), ONE_TRY));
      expect(failure).toBeInstanceOf(ForgeGaveNoAnswer);
      expect(String(failure)).toMatch(
        /^Error: The remote did not take the trunk main of boros\. Git said: [\s\S]*curl 56 Recv failure/,
      );
    } finally {
      stopWatching();
    }
    expect(await commitAt(url, "main")).toBe(ours);
    await followRemote(repository, "main", remoteAt(url), ONE_TRY);
    expect(await commitAt(repository, "refs/boros/remote/main")).toBe(ours);
  });

  it("was refused when a hook there said no, or when no repository is there", async () => {
    const url = await createRemote(folder, repository);
    await commitVerifiedHere();
    await receivingWith(url, 'echo "Nobody writes here."\nexit 1');
    for (const address of [url, join(folder, "nowhere.git")]) {
      const failure = await failureOf(followRemote(repository, "main", remoteAt(address), ONE_TRY));
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(ForgeGaveNoAnswer);
    }
  });
});

describe("a remote that is asked again after each wait", () => {
  it.each([
    { first: "silent", last: "refusing", isNoAnswer: false },
    { first: "refusing", last: "silent", isNoAnswer: true },
  ])("is $last by its last answer, though the first one was $first", async ({ last, isNoAnswer }) => {
    const words = {
      silent: "ssh: Could not resolve hostname example.test: Name or service not known",
      refusing: "git@example.test: Permission denied (publickey).",
    };
    const mark = join(folder, "asked");
    const [before, after] =
      last === "silent" ? [words.refusing, words.silent] : [words.silent, words.refusing];
    const stopWatching = watchingGit(join(folder, "bin"), {
      before: `if [ -e '${mark}' ]; then echo '${after}' >&2; else touch '${mark}'; echo '${before}' >&2; fi; exit 128`,
    });
    const twoTries: Retries = { pausesMs: [1], pause: async () => {} };
    try {
      const failure = await failureOf(followRemote(repository, "main", remoteAt("unused"), twoTries));
      expect(failure instanceof ForgeGaveNoAnswer).toBe(isNoAnswer);
      expect(String(failure)).toContain(`Git said: ${after}`);
    } finally {
      stopWatching();
    }
  });
});

describe("the git that reaches a remote", () => {
  it("is asked in English, whatever the language of the machine", async () => {
    const url = await createRemote(folder, repository);
    await commitVerifiedHere();
    const seen = join(folder, "language");
    const stopWatching = watchingGit(join(folder, "bin"), {
      before: `case "$*" in *" fetch "*|*" push "*) echo "$LC_MESSAGES" >> '${seen}';; esac`,
    });
    try {
      await followRemote(repository, "main", remoteAt(url), ONE_TRY);
    } finally {
      stopWatching();
    }
    expect(readFileSync(seen, "utf8")).toBe("C\nC\n");
  });
});
