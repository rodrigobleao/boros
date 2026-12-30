import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitCheckup, type GitLook } from "../checkup.ts";
import type { GitResult } from "../shared/git.ts";
import { createRepository } from "../testing/index.ts";
import { reachOf } from "../trunk/remote.ts";

const root = mkdtempSync(join(tmpdir(), "boros-checkup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folder = "";
let repository = "";
let count = 0;
beforeEach(async () => {
  count += 1;
  folder = join(root, `case-${count}`);
  mkdirSync(folder);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
});

function shop(more: object = {}): ProjectConfig {
  return ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, ...more });
}

/** A git that answers what a test says, and writes down what it was asked and what it was given to reach a remote. */
function scripted(answer: (args: readonly string[]) => Partial<GitResult>) {
  const calls: { args: readonly string[]; reach: Readonly<Record<string, string>> | undefined }[] = [];
  const run: GitLook = async (args, reach) => {
    calls.push({ args, reach });
    return { ok: true, output: "", status: undefined, ...answer(args) };
  };
  return { run, calls };
}

describe("a look at git, with a git that a test plays", () => {
  const versionOf = async (said: Partial<GitResult>) => {
    const [found] = await new GitCheckup(scripted(() => said).run).examine({ projects: [] });
    return found;
  };

  it("takes the least version and every newer one, whatever else git says around it", async () => {
    for (const [said, shown] of [
      ["git version 2.38.0", "2.38.0"],
      ["git version 2.38", "2.38.0"],
      ["git version 2.38.1", "2.38.1"],
      ["git version 2.39.5 (Apple Git-154)", "2.39.5"],
      ["git version 3.0.0", "3.0.0"],
      ["git version 2.100.0", "2.100.0"],
    ]) {
      expect(await versionOf({ output: said ?? "" })).toEqual({
        name: "git",
        status: "ok",
        seen: `git ${shown} is here; boros needs 2.38.0 or newer.`,
      });
    }
  });

  it("is wrong with an older git, and says which is here and which is the least", async () => {
    for (const old of ["2.37.9", "1.99.99", "2.9.40"]) {
      expect(await versionOf({ output: `git version ${old}` })).toEqual({
        name: "git",
        status: "wrong",
        seen: `git ${old} is here, and boros needs 2.38.0 or newer: an older one cannot put a stream on top of the trunk again.`,
        advice:
          "Install git 2.38.0 or newer, in a folder that comes first on the PATH boros is started with.",
      });
    }
  });

  it("is wrong when git does not answer, or answers no version", async () => {
    const missing = {
      name: "git",
      status: "wrong",
      seen: "git did not answer when asked for its version, and boros needs 2.38.0 or newer.",
      advice: "Install git 2.38.0 or newer, in a folder that is on the PATH boros is started with.",
    };
    expect(await versionOf({ ok: false, output: "spawn git ENOENT 9.9.9" })).toEqual({
      ...missing,
      said: "spawn git ENOENT 9.9.9",
    });
    expect(await versionOf({ output: "git, I think" })).toEqual({ ...missing, said: "git, I think" });
  });

  it("asks for the version and nothing else when there is no project", async () => {
    const git = scripted(() => ({ output: "git version 2.50.0" }));
    await new GitCheckup(git.run).examine({ projects: [] });
    expect(git.calls).toEqual([{ args: ["--version"], reach: undefined }]);
  });

  it("reads a remote with the credential program of the project and what reaching needs, and only lists it", async () => {
    const theirs = "a".repeat(40);
    const git = scripted((args) => {
      if (args.includes("--version")) return { output: "git version 2.50.0" };
      if (args.includes("ls-remote")) return { output: `${theirs}\trefs/heads/live` };
      if (args.includes("--is-bare-repository")) return { output: "true" };
      // As git answers when the repository names no program to run on files.
      if (args.includes("config")) return { ok: false };
      return { output: theirs };
    });
    const url = "https://example.test/acme/shop.git";
    const project = shop({ remote: { url, branch: "live", credentials: ["hand over", "it's"] } });

    const found = await new GitCheckup(git.run).examine({ projects: [project] });

    expect(found.map((finding) => finding.status)).toEqual(["ok", "ok", "ok"]);
    const reaching = git.calls.filter((call) => call.reach !== undefined);
    expect(reaching).toEqual([
      {
        args: [
          "-c",
          "credential.helper=",
          "-c",
          "credential.helper=!'hand over' 'it'\\''s'",
          "ls-remote",
          "--",
          url,
          "refs/heads/live",
        ],
        reach: { ...reachOf(process.env), GIT_ALLOW_PROTOCOL: "https" },
      },
    ]);
    const asked = git.calls.map((call) => call.args.join(" "));
    expect(asked).toContain(`--git-dir ${repository} rev-parse --is-bare-repository`);
    expect(asked).toContain(`--git-dir ${repository} rev-parse --verify --quiet refs/heads/main^{commit}`);
    for (const words of asked) expect(words).not.toMatch(/\b(fetch|push|update-ref|init)\b/);
  });

  it("reads the commit of the remote from the first line of the list, and takes a longer id too", async () => {
    const theirs = "b".repeat(64);
    const git = scripted((args) => {
      if (args.includes("--version")) return { output: "git version 2.50.0" };
      if (args.includes("ls-remote")) return { output: `${theirs}\trefs/heads/main\n` };
      if (args.includes("--is-bare-repository")) return { output: "true" };
      if (args.includes("--verify")) return { output: "c".repeat(64) };
      return { ok: !args.includes("merge-base") };
    });
    const found = await new GitCheckup(git.run).examine({
      projects: [shop({ remote: { url: "/remote.git" } })],
    });
    expect(found[2]).toMatchObject({ status: "wrong", said: `${"c".repeat(64)} here and ${theirs} there` });
    const asked = git.calls.map((call) => call.args.slice(2).join(" "));
    expect(asked).toContain(`cat-file -e ${theirs}^{commit}`);
    expect(asked).toContain(`merge-base --is-ancestor ${"c".repeat(64)} ${theirs}`);
    expect(asked).toContain(`merge-base --is-ancestor ${theirs} ${"c".repeat(64)}`);
  });

  it("looks at every project, each under its own name, in the order they were given", async () => {
    const blog = ProjectConfigSchema.parse({
      id: "blog",
      organization: "acme",
      repository: join(folder, "no.git"),
    });
    const found = await new GitCheckup().examine({ projects: [shop(), blog] });
    expect(found.map((finding) => `${finding.name} ${finding.project ?? ""} ${finding.status}`)).toEqual([
      "git  ok",
      "repository shop ok",
      "remote shop absent",
      "repository blog wrong",
      "remote blog absent",
    ]);
  });
});
