import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { answerFor, approverFor, isWorkOf, learnWorkspaceAtStart } from "../approver.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-approver-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const workspace = join(root, "workspace");
const outside = join(root, "outside");
mkdirSync(join(workspace, "src"), { recursive: true });
mkdirSync(outside);
writeFileSync(join(workspace, ".git"), "gitdir: /somewhere/else\n");
writeFileSync(join(outside, "target.txt"), "not yours");
symlinkSync(outside, join(workspace, "way-out"));
symlinkSync(join(outside, "target.txt"), join(workspace, "linked.txt"));

const atStart = learnWorkspaceAtStart(workspace);

const approved = (tool: string, input: unknown) =>
  answerFor(atStart, tool, input, "write").behavior === "allow";

describe("the answer of boros to a tool call that Claude Code would ask about", () => {
  it("approves every shell command, which the sandbox holds", () => {
    expect(approved("Bash", { command: "find . -name '*.md' -exec cat {} \\;" })).toBe(true);
  });

  it("approves a change to a file in the workspace, also one that does not exist yet", () => {
    expect(approved("Edit", { file_path: join(workspace, "src", "model.ts") })).toBe(true);
    expect(approved("Write", { file_path: join(workspace, "new", "folder", "file.txt") })).toBe(true);
    expect(approved("NotebookEdit", { notebook_path: join(workspace, "analysis.ipynb") })).toBe(true);
    expect(approved("Edit", { file_path: "src/relative.ts" })).toBe(true);
  });

  it("approves a change in a folder that configures a tool, which here is content like any other", () => {
    expect(
      approved("Edit", { file_path: join(workspace, "guidelines/git/files/.claude/rules/git.md") }),
    ).toBe(true);
    expect(approved("Write", { file_path: join(workspace, ".vscode/settings.json") })).toBe(true);
    expect(approved("Write", { file_path: join(workspace, ".husky/pre-commit") })).toBe(true);
  });

  it("never approves a change to the link between the workspace and its repository", () => {
    expect(approved("Write", { file_path: join(workspace, ".git") })).toBe(false);
    expect(approved("Write", { file_path: join(workspace, ".git", "config") })).toBe(false);
    expect(approved("Edit", { file_path: ".git/hooks/pre-commit" })).toBe(false);
  });

  it("does not approve a change outside the workspace, by any way of writing its path", () => {
    expect(approved("Write", { file_path: join(outside, "escaped.txt") })).toBe(false);
    expect(approved("Write", { file_path: join(workspace, "..", "outside", "escaped.txt") })).toBe(false);
    expect(approved("Edit", { file_path: "../outside/target.txt" })).toBe(false);
    expect(approved("Write", { file_path: workspace })).toBe(false);
  });

  it("does not approve a change that a link in the workspace would carry outside", () => {
    expect(approved("Write", { file_path: join(workspace, "way-out", "escaped.txt") })).toBe(false);
    expect(approved("Edit", { file_path: join(workspace, "linked.txt") })).toBe(false);
    expect(isWorkOf(atStart, join(workspace, "way-out", "deeper", "new.txt"))).toBe(false);
  });

  it("does not approve a new file that a link to a name not there yet would make outside", () => {
    symlinkSync(join(outside, "not-there-yet.txt"), join(workspace, "dangling.txt"));
    expect(approved("Write", { file_path: join(workspace, "dangling.txt") })).toBe(false);
  });

  it("does not approve a change where nothing can tell what a path leads to, nor in a workspace that had no place", () => {
    symlinkSync("circle", join(workspace, "circle"));
    expect(approved("Write", { file_path: join(workspace, "circle", "new.txt") })).toBe(false);
    const circular = learnWorkspaceAtStart(join(workspace, "circle"));
    expect(isWorkOf(circular, join(workspace, "src", "model.ts"))).toBe(false);
  });

  it("refuses a tool that a run does not have, and a call it cannot read, saying why", () => {
    expect(answerFor(atStart, "WebFetch", { url: "https://example.com" }, "write")).toMatchObject({
      behavior: "deny",
      message: expect.stringContaining("not allowed in a run"),
    });
    expect(answerFor(atStart, "Edit", { path: "no file_path here" }, "write")).toMatchObject({
      behavior: "deny",
      message: expect.stringContaining("only inside its own workspace"),
    });
    expect(approved("Write", "not an object")).toBe(false);
    expect(approved("AskUserQuestion", { question: "May I?" })).toBe(false);
  });
});

describe("the answer of boros in a run that only reads", () => {
  it("approves a shell command, which the sandbox keeps from writing, and no change to a file", () => {
    const file = { file_path: join(workspace, "src", "model.ts") };
    expect(answerFor(atStart, "Bash", { command: "git diff main...HEAD" }, "read").behavior).toBe("allow");
    expect(answerFor(atStart, "Edit", file, "read")).toMatchObject({
      behavior: "deny",
      message: expect.stringContaining("only reads"),
    });
    expect(answerFor(atStart, "Write", file, "read").behavior).toBe("deny");
  });
});

describe("the answer of boros in a run that reaches the web", () => {
  const webOnly = {
    behavior: "deny",
    message:
      "This run reaches the web and nothing else: it may only search the web and fetch a page, and nobody can approve another call while it goes on.",
  };

  it("approves a search of the web and the fetch of a page", () => {
    expect(answerFor(atStart, "WebSearch", { query: "how others sell books" }, "web")).toEqual({
      behavior: "allow",
    });
    expect(
      answerFor(atStart, "WebFetch", { url: "https://example.com", prompt: "Quote it." }, "web"),
    ).toEqual({ behavior: "allow" });
  });

  it.each([
    ["a shell command", "Bash", { command: "cat ~/.ssh/id_ed25519" }],
    ["the reading of a file", "Read", { file_path: join(workspace, "src", "model.ts") }],
    ["a search of files by name", "Glob", { pattern: "**/*" }],
    ["a search of files by content", "Grep", { pattern: "TOKEN" }],
    ["the change of a file", "Edit", { file_path: join(workspace, "src", "model.ts") }],
    ["the writing of a file", "Write", { file_path: join(workspace, "new.txt") }],
    ["the change of a notebook", "NotebookEdit", { notebook_path: join(workspace, "analysis.ipynb") }],
    ["a tool nobody knows", "Teleport", { to: "anywhere" }],
  ])("refuses %s, saying why", (_call, tool, input) => {
    expect(answerFor(atStart, tool, input, "web")).toEqual(webOnly);
  });

  it.each(["write", "read"] as const)("refuses the web tools to a run with the access %s", (access) => {
    const notForRun = {
      behavior: "deny",
      message: "This call is not allowed in a run, and nobody can approve it while the run goes on.",
    };
    expect(answerFor(atStart, "WebSearch", { query: "books" }, access)).toEqual(notForRun);
    expect(answerFor(atStart, "WebFetch", { url: "https://example.com" }, access)).toEqual(notForRun);
  });
});

describe("what Claude Code calls in the place of a person", () => {
  it("gives the same answers", async () => {
    const ask = approverFor(workspace, "write");
    const options = { signal: new AbortController().signal, toolUseID: "tool-1", requestId: "request-1" };
    expect(await ask("Bash", { command: "ls" }, options)).toEqual({ behavior: "allow" });
    expect(await ask("Write", { file_path: join(outside, "escaped.txt") }, options)).toMatchObject({
      behavior: "deny",
    });
  });

  it("judges a file by the place that the workspace had when the run started, once a link is there", async () => {
    const [replaced, elsewhere] = [join(root, "replaced"), join(root, "elsewhere")];
    for (const made of [replaced, elsewhere]) mkdirSync(made);
    const options = { signal: new AbortController().signal, toolUseID: "tool-2", requestId: "request-2" };
    const ask = approverFor(replaced, "write");
    const file = { file_path: join(replaced, "new.txt") };
    expect(await ask("Write", file, options)).toEqual({ behavior: "allow" });
    rmSync(replaced, { recursive: true });
    symlinkSync(elsewhere, replaced);
    expect(await ask("Write", file, options)).toMatchObject({ behavior: "deny" });
    expect(await ask("Write", { file_path: "relative.txt" }, options)).toMatchObject({ behavior: "deny" });
  });
});
