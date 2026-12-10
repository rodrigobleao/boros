import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { appendLessons } from "../project/lessons";
import { References } from "../project/references";
import { detectStack, loadStackRules } from "../project/stack";
import { rateLimits } from "../runtimes/codex";
import { preyHistory } from "./history";
import { loadPrey, preyFor } from "./prey";
import { PreyService } from "./service";

const preyDir = join(import.meta.dirname, "../../test/fixtures/prey");
const tmp = () => tempDir("cat");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

describe("prey", () => {
  it("loads every item of a prey without errors", () => {
    const { items, errors } = loadPrey(preyDir);
    expect(errors).toEqual([]);
    expect(items.map((i) => i.name)).toContain("conventional-commits");
  });

  it("offers the items that fit the stack", () => {
    const { items } = loadPrey(preyDir);
    const names = preyFor(items, ["python"], [tmp()], preyHistory(preyDir)).map((v) => v.item.name);
    expect(names).toContain("testing");
    expect(names).not.toContain("react-native");
  });
});

describe("adoption by content", () => {
  const RULE = ".claude/rules/testing.md";
  const TEMPLATE = "docs/testing-template.md";
  const current = readFileSync(join(preyDir, "guidelines/testing/files", RULE), "utf8");
  const legacy = `---\nmetadata:\n  boros-prey: testing@0.9.0\n---\n\n${current}`;

  const put = (root: string, path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const commit = (dir: string, message: string) => {
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
  };
  const publish = (prey: string, version: string, files: Record<string, string>) => {
    const item = join(prey, "guidelines/testing/item.yaml");
    writeFileSync(item, readFileSync(item, "utf8").replace(/^version: .*$/m, `version: ${version}`));
    for (const [path, content] of Object.entries(files))
      put(prey, `guidelines/testing/files/${path}`, content);
    commit(prey, version);
  };

  /**
   * The fixture prey with a past: "testing" shipped its rule with the old metadata at 0.9.0, a different one at
   * 0.9.5, and today's at 1.0.0. A second file stayed the same from 0.9.0 to 0.9.5 and changed at 1.0.0.
   * `folder` places the prey inside the repository that holds its history.
   */
  function preyWithHistory(folder = "."): string {
    const repo = tmp();
    const dir = join(repo, folder);
    cpSync(preyDir, dir, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    publish(dir, "0.9.0", { [RULE]: legacy, [TEMPLATE]: "# Template\n" });
    publish(dir, "0.9.5", { [RULE]: "# Tests, second take\n" });
    publish(dir, "1.0.0", { [RULE]: current, [TEMPLATE]: "# Template, revised\n" });
    return dir;
  }

  const testingIn = (repoFiles: Record<string, string>, dir = preyWithHistory()) => {
    const repo = tmp();
    for (const [path, content] of Object.entries(repoFiles)) put(repo, path, content);
    const view = preyFor(loadPrey(dir).items, ["python"], [repo], preyHistory(dir));
    const found = view.find((v) => v.item.name === "testing");
    return { adopted: found?.adopted ?? null, updateAvailable: found?.updateAvailable ?? false };
  };

  it("recognises a file identical to the current version, without frontmatter", () => {
    expect(testingIn({ [RULE]: current })).toEqual({ adopted: "1.0.0", updateAvailable: false });
  });

  it("recognises a file identical to an older version", () => {
    expect(testingIn({ [RULE]: "# Tests, second take\n" })).toEqual({
      adopted: "0.9.5",
      updateAvailable: true,
    });
  });

  it("recognises a file still carrying the old metadata as that version", () => {
    expect(testingIn({ [RULE]: legacy })).toEqual({ adopted: "0.9.0", updateAvailable: true });
  });

  it("recognises a rule the project moved", () => {
    expect(testingIn({ ".claude/rules/quality/tests.md": current }).adopted).toBe("1.0.0");
  });

  it.each([
    ["edited", `${current}- And our own rule.\n`],
    ["edited but still carrying the old metadata", `${legacy}- And our own rule.\n`],
  ])("does not report a file %s as adopted", (_name, content) => {
    expect(testingIn({ [RULE]: content }).adopted).toBeNull();
  });

  it("reports the version most files match when one of them is the same in several versions", () => {
    expect(testingIn({ [RULE]: legacy, [TEMPLATE]: "# Template\n" }).adopted).toBe("0.9.0");
  });

  it("reports the newest of the versions that shipped the same file", () => {
    expect(testingIn({ [TEMPLATE]: "# Template\n" }).adopted).toBe("0.9.5");
  });

  it("recognises what the prey publishes after its history was first read", () => {
    const dir = preyWithHistory();
    expect(testingIn({ [RULE]: current }, dir).updateAvailable).toBe(false);
    publish(dir, "1.1.0", { [RULE]: "# Tests, third take\n" });
    expect(testingIn({ [RULE]: current }, dir)).toEqual({ adopted: "1.0.0", updateAvailable: true });
  });

  it("reads the history of a prey that is a folder of a larger repository", () => {
    expect(testingIn({ [RULE]: legacy }, preyWithHistory("nested/prey")).adopted).toBe("0.9.0");
  });
});

describe("project files", () => {
  it("detects the stack from manifests", () => {
    const repo = tmp();
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ dependencies: { react: "19", "react-native": "0.80", zustand: "5" } }),
    );
    writeFileSync(join(repo, "tsconfig.json"), "{}");
    writeFileSync(join(repo, "requirements.txt"), "Django==5.2\n");
    expect(detectStack(repo, loadStackRules(preyDir))).toEqual([
      "node",
      "python",
      "react",
      "react-native",
      "typescript",
    ]);
  });

  it("appends lessons once, in a standard rules file", () => {
    const wt = tmp();
    expect(appendLessons(wt, "APP-1", ["Run docker compose up db before integration tests"])).toBe(true);
    expect(appendLessons(wt, "APP-2", ["Run docker compose up db before integration tests"])).toBe(false);
    const text = execFileSync("cat", [join(wt, ".claude/rules/lessons.md")]).toString();
    expect(text).toContain("- Run docker compose up db before integration tests (APP-1)");
  });

  it("checks out a reference implementation pinned to a commit", async () => {
    const source = tmp();
    git(source, "init", "-q", "-b", "main");
    mkdirSync(join(source, "src/store"), { recursive: true });
    writeFileSync(join(source, "src/store/index.ts"), "export const v = 1;\n");
    git(source, "add", "-A");
    git(source, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "v1");
    const first = git(source, "rev-parse", "HEAD");
    writeFileSync(join(source, "src/store/index.ts"), "export const v = 2;\n");
    git(source, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "v2");

    const refs = new References(join(tmp(), "refs"), () => source);
    expect(await refs.resolve("me/source")).toBe(git(source, "rev-parse", "HEAD"));
    const dir = await refs.checkout("me/source", first);
    expect(execFileSync("cat", [join(dir, "src/store/index.ts")]).toString()).toContain("v = 1");
  });
});

describe("prey evidence", () => {
  it("counts projects, merged cards and first-pass cards per adopted item", () => {
    const repo = tmp();
    mkdirSync(join(repo, ".claude/rules"), { recursive: true });
    cpSync(
      join(preyDir, "guidelines/testing/files/.claude/rules/testing.md"),
      join(repo, ".claude/rules/testing.md"),
    );
    const svc = new PreyService({ dir: preyDir, db: new Db(":memory:") });
    svc.recordMerge("app", "APP-1", repo, true);
    svc.recordMerge("app", "APP-2", repo, false);
    svc.recordMerge("api", "API-1", repo, true);
    expect(svc.evidence().get("testing")).toEqual({ projects: 2, cards: 3, firstPass: 2 });
  });
});

describe("vendor-neutral quota", () => {
  it("maps Codex primary and secondary limits to session and weekly windows, as fractions", () => {
    const now = Date.parse("2026-12-03T12:00:00Z");
    const events = rateLimits(
      {
        type: "token_count",
        rate_limits: {
          primary: { used_percent: 42, window_minutes: 300, resets_in_seconds: 3600 },
          secondary: { used_percent: 10, window_minutes: 10080 },
        },
      },
      now,
    );
    expect(events).toEqual([
      {
        type: "rate_limit",
        window: "session",
        windowMinutes: 300,
        utilization: 0.42,
        resetsAt: "2026-12-03T13:00:00.000Z",
        rejected: false,
        source: "rate_limits",
      },
      {
        type: "rate_limit",
        window: "weekly",
        windowMinutes: 10080,
        utilization: 0.1,
        resetsAt: null,
        rejected: false,
        source: "rate_limits",
      },
    ]);
  });
});
