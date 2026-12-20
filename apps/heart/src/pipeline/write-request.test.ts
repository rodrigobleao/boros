import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Card, WriteRequest } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { applyWrite, prepareWrite, scopeMatcher } from "./write-request";

const fixtures = join(import.meta.dirname, "../../test/fixtures/prey");
const SKILL = ".claude/skills/systematic-debugging/SKILL.md";
const tmp = () => tempDir("write");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();
const put = (root: string, path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

function worktree(): string {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@t");
  git(dir, "commit", "-qm", "init", "--allow-empty");
  return dir;
}

const skill = (body: string) => `---\nname: tidy\n---\n\n${body}\n`;

/** A prey with history: "tidy" was published at 1.0.0 and is now at 1.1.0. */
function prey(): string {
  const dir = tmp();
  const item = "skills/tidy";
  const publish = (version: string, body: string) => {
    put(
      dir,
      `${item}/item.yaml`,
      `name: tidy\nkind: skill\nversion: ${version}\ndescription: Tidy up.\napplies: [all]\nquestion: Add it?\n`,
    );
    put(dir, `${item}/files/.claude/skills/tidy/SKILL.md`, skill(body));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", version);
  };
  git(dir, "init", "-q", "-b", "main");
  publish("1.0.0", "Tidy.");
  publish("1.1.0", "Tidy well.");
  return dir;
}

const card = (writeScope: string[] = [".claude/**"]): Card => ({
  id: "APP-1",
  title: "Card",
  project: "app",
  repo: "web",
  type: "chore",
  risk: "low",
  status: "in_progress",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope,
  tokenBudget: 1000,
  acceptance: ["it works"],
  createdAt: "2026-12-03T00:00:00Z",
  references: [],
});

const prepare = (ask: unknown, wt: string, c = card(), preyDir = fixtures) =>
  prepareWrite({ ask, project: "app", card: c, worktree: wt, preyDir });
const authored = (...paths: string[]) => ({ files: paths.map((path) => ({ path, content: "x\n" })) });

describe("write request validation", () => {
  it.each([
    ["outside the write scope", ".claude/agents/a.md", /outside the card's write scope/],
    ["outside the protected paths", "src/index.ts", /not under a protected path/],
    ["in the rules folder", ".claude/rules/a.md", /not under a protected path/],
    ["a settings file", ".claude/settings.json", /settings file/],
    ["a local settings file", ".claude/settings.local.json", /settings file/],
    ["a settings file in another case", ".claude/Settings.JSON", /settings file/],
    ["a nested settings file", ".claude/skills/a/.claude/settings.json", /settings file/],
    ["climbing out", ".claude/skills/../../x", /not a plain relative path/],
    ["absolute", "/etc/passwd", /not a plain relative path/],
    ["inside a .git folder", ".claude/skills/a/.git/config", /not a plain relative path/],
  ])("rejects a path %s", async (_name, path, reason) => {
    const wt = worktree();
    const scope = card([".claude/skills/**", ".claude/settings*", "src/**", ".claude/rules/**"]);
    // One good file does not save a request with a bad one.
    const result = await prepare(authored(".claude/skills/ok/SKILL.md", path), wt, scope);
    expect(result).toMatchObject({ outcome: "rejected", reason: expect.stringMatching(reason) });
    expect(existsSync(join(wt, ".claude"))).toBe(false);
  });

  it("rejects malformed requests and unknown or outdated prey items", async () => {
    const wt = worktree();
    for (const ask of [
      undefined,
      {},
      { files: [] },
      { prey: "tidy" },
      { prey: "systematic-debugging@1.0.0", ...authored(".claude/skills/a/SKILL.md") },
      { prey: "missing@1.0.0" },
      { prey: "systematic-debugging@0.0.1" },
      // Ships a rules file, which is not a protected path.
      { prey: "testing@1.0.0" },
      authored(".claude/skills/a/SKILL.md", ".claude/skills/A/SKILL.md"),
    ])
      expect((await prepare(ask, wt)).outcome).toBe("rejected");
  });

  it("never follows a symbolic link in the worktree", async () => {
    const wt = worktree();
    const outside = tmp();
    mkdirSync(join(wt, ".claude"));
    symlinkSync(outside, join(wt, ".claude/skills"));
    const result = await prepare(authored(".claude/skills/a.md"), wt);
    expect(result).toMatchObject({ outcome: "rejected", reason: expect.stringMatching(/symbolic link/) });
  });
});

describe("test repositories", () => {
  // git starts `git maintenance run --auto --detach` after a commit. It outlives the commit and writes in .git, so
  // removing .git right after (as a test below does) failed with ENOTEMPTY now and then.
  it("leave no git process writing in them after a commit", () => {
    const trace = join(tmp(), "trace");
    const before = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    try {
      prey();
    } finally {
      if (before === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = before;
    }
    const log = readFileSync(trace, "utf8");
    expect(log).toContain("built-in: git commit");
    expect(log).not.toContain("maintenance run");
  });
});

describe("prey copies", () => {
  it("reads the files from the prey at its current version, labelled identical", async () => {
    const result = await prepare({ prey: "systematic-debugging@1.0.0" }, worktree());
    if (result.outcome !== "ready") throw new Error(result.outcome);
    const shipped = readFileSync(join(fixtures, "skills/systematic-debugging/files", SKILL), "utf8");
    expect(WriteRequest.parse(result.request)).toMatchObject({
      project: "app",
      card: "APP-1",
      kind: "prey",
      item: "systematic-debugging@1.0.0",
      label: "identical to systematic-debugging@1.0.0",
      files: [{ path: SKILL, current: null, proposed: shipped }],
    });
  });

  it("lands the files exactly as they are in the prey", async () => {
    const wt = worktree();
    const result = await prepare({ prey: "systematic-debugging@1.0.0" }, wt);
    if (result.outcome !== "ready") throw new Error(result.outcome);
    await applyWrite(wt, result, "chore: apply");
    const shipped = readFileSync(join(fixtures, "skills/systematic-debugging/files", SKILL));
    expect(readFileSync(join(wt, SKILL)).equals(shipped)).toBe(true);
  });

  it("updates a file that is still what the adopted version shipped", async () => {
    const wt = worktree();
    put(wt, ".claude/skills/tidy/SKILL.md", skill("Tidy."));
    const result = await prepare({ prey: "tidy@1.1.0" }, wt, card(), prey());
    expect(result).toMatchObject({
      outcome: "ready",
      request: { files: [{ current: skill("Tidy."), proposed: skill("Tidy well.") }] },
    });
  });

  it.each([
    ["changed by the project", skill("Tidy, but our way.")],
    ["written by the project", "# Our own tidy skill\n"],
    ["that no version of the prey shipped", skill("Tidy a bit.")],
  ])("reports a conflict with the diff for a file %s, writing nothing", async (_name, existing) => {
    const wt = worktree();
    put(wt, ".claude/skills/tidy/SKILL.md", existing);
    const result = await prepare({ prey: "tidy@1.1.0" }, wt, card(), prey());
    if (result.outcome !== "conflict") throw new Error(result.outcome);
    expect(result.paths).toEqual([".claude/skills/tidy/SKILL.md"]);
    expect(result.diff).toContain("+Tidy well.");
    expect(result.diff).toContain(`-${existing.trimEnd().split("\n").at(-1)}`);
    expect(readFileSync(join(wt, ".claude/skills/tidy/SKILL.md"), "utf8")).toBe(existing);
  });

  it("cannot recognise an older version without the prey's history", async () => {
    const wt = worktree();
    const dir = prey();
    rmSync(join(dir, ".git"), { recursive: true });
    put(wt, ".claude/skills/tidy/SKILL.md", skill("Tidy."));
    expect((await prepare({ prey: "tidy@1.1.0" }, wt, card(), dir)).outcome).toBe("conflict");
  });

  it("keeps prey scripts executable", async () => {
    const dir = tmp();
    cpSync(join(fixtures, "skills"), join(dir, "skills"), { recursive: true });
    const script = join(dir, "skills/systematic-debugging/files/.claude/skills/systematic-debugging/run.sh");
    writeFileSync(script, "#!/bin/sh\n", { mode: 0o755 });
    const wt = worktree();
    const result = await prepare({ prey: "systematic-debugging@1.0.0" }, wt, card(), dir);
    if (result.outcome !== "ready") throw new Error(result.outcome);
    await applyWrite(wt, result, "chore: apply");
    expect(git(wt, "ls-files", "-s", ".claude/skills/systematic-debugging/run.sh")).toMatch(/^100755/);
  });
});

describe("applying a write request", () => {
  async function ready(wt: string, ...paths: string[]) {
    const result = await prepare(authored(...paths), wt);
    if (result.outcome !== "ready") throw new Error(result.outcome);
    return result;
  }

  it("writes and commits exactly the requested files, even ignored ones", async () => {
    const wt = worktree();
    put(wt, ".gitignore", ".claude/\n");
    put(wt, "unrelated.txt", "work in progress\n");
    const written = await applyWrite(wt, await ready(wt, ".claude/commands/go.md"), "chore: apply");
    expect(written).toEqual([".claude/commands/go.md"]);
    expect(git(wt, "show", "--name-only", "--format=%s", "HEAD").split("\n")).toEqual([
      "chore: apply",
      "",
      ".claude/commands/go.md",
    ]);
    expect(git(wt, "status", "--porcelain")).toContain("unrelated.txt");
  });

  it("writes nothing if a target changed after the user saw the request", async () => {
    const wt = worktree();
    const prepared = await ready(wt, ".claude/agents/a.md", ".claude/agents/b.md");
    put(wt, ".claude/agents/b.md", "changed meanwhile\n");
    await expect(applyWrite(wt, prepared, "chore: apply")).rejects.toThrow(/changed after the request/);
    expect(existsSync(join(wt, ".claude/agents/a.md"))).toBe(false);
  });

  it("writes nothing through a link planted after the request was made", async () => {
    const wt = worktree();
    const outside = tmp();
    const prepared = await ready(wt, ".claude/hooks/run.sh");
    mkdirSync(join(wt, ".claude"));
    symlinkSync(outside, join(wt, ".claude/hooks"));
    await expect(applyWrite(wt, prepared, "chore: apply")).rejects.toThrow(/symbolic link/);
    expect(existsSync(join(outside, "run.sh"))).toBe(false);
  });

  it("restores the worktree when the commit fails", async () => {
    const wt = worktree();
    put(wt, ".claude/agents/a.md", "before\n");
    const prepared = await ready(wt, ".claude/agents/a.md", ".claude/agents/new.md");
    writeFileSync(join(wt, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await expect(applyWrite(wt, prepared, "chore: apply")).rejects.toThrow();
    expect(readFileSync(join(wt, ".claude/agents/a.md"), "utf8")).toBe("before\n");
    expect(existsSync(join(wt, ".claude/agents/new.md"))).toBe(false);
    expect(git(wt, "diff", "--cached", "--name-only")).toBe("");
  });
});

describe("a card's own changelog fragment in its write scope (boros#1452)", () => {
  const card = { id: "boros#1452", repo: "boros", writeScope: ["apps/heart/src/**"] };

  it("counts the card's own fragment as in scope although the scope does not list it", () => {
    expect(scopeMatcher(card)("brain/changelog.d/boros-1452.md")).toBe(true);
  });

  it("counts it as in scope when the scope lists it too", () => {
    const listed = { ...card, writeScope: [...card.writeScope, "brain/changelog.d/boros-1452.md"] };
    expect(scopeMatcher(listed)("brain/changelog.d/boros-1452.md")).toBe(true);
  });

  it("still counts another card's fragment as out of scope", () => {
    expect(scopeMatcher(card)("brain/changelog.d/boros-1421.md")).toBe(false);
    expect(scopeMatcher(card)("brain/changelog.d/boros#1452.md")).toBe(false);
  });
});
