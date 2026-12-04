import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { appendLessons } from "../project/lessons";
import { References } from "../project/references";
import { detectStack, loadStackRules } from "../project/stack";
import { rateLimits } from "../runtimes/codex";
import { adoptedItems, loadPrey, preyFor } from "./prey";
import { PreyService } from "./service";

const preyDir = join(import.meta.dirname, "../../test/fixtures/prey");
const tmp = () => mkdtempSync(join(tmpdir(), "boros-cat-"));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

describe("prey", () => {
  it("loads every item of a prey without errors", () => {
    const { items, errors } = loadPrey(preyDir);
    expect(errors).toEqual([]);
    expect(items.map((i) => i.name)).toContain("conventional-commits");
    // Every markdown payload declares where it came from, so adoption can be detected later.
    for (const item of items) {
      for (const f of item.files.filter((x) => x.endsWith(".md") && !x.includes("docs/adr/0000"))) {
        expect(execFileSync("cat", [join(item.dir, "files", f)]).toString(), `${item.name}/${f}`).toContain(
          `boros-prey: ${item.name}@${item.version}`,
        );
      }
    }
  });

  it("offers items that fit the stack and flags updates for adopted ones", () => {
    const { items } = loadPrey(preyDir);
    const repo = tmp();
    mkdirSync(join(repo, ".claude/rules"), { recursive: true });
    writeFileSync(
      join(repo, ".claude/rules/testing.md"),
      "---\nmetadata:\n  boros-prey: testing@0.9.0\n---\n\n# Tests\n",
    );
    const view = preyFor(items, ["python"], [repo]);
    const names = view.map((v) => v.item.name);
    expect(names).toContain("testing");
    expect(names).not.toContain("react-native");
    const testing = view.find((v) => v.item.name === "testing");
    expect(testing?.adopted).toBe("0.9.0");
    expect(testing?.updateAvailable).toBe(true);
    expect(adoptedItems(repo).get("testing")).toBe("0.9.0");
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
    writeFileSync(
      join(repo, ".claude/rules/testing.md"),
      "---\nmetadata:\n  boros-prey: testing@1.0.0\n---\n",
    );
    const svc = new PreyService({ dir: preyDir, db: new Db(":memory:") });
    svc.recordMerge("app", "APP-1", repo, true);
    svc.recordMerge("app", "APP-2", repo, false);
    svc.recordMerge("api", "API-1", repo, true);
    expect(svc.evidence().get("testing")).toEqual({ projects: 2, cards: 3, firstPass: 2 });
  });
});

describe("vendor-neutral quota", () => {
  it("maps Codex primary and secondary limits to session and weekly windows", () => {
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
        utilizationPct: 42,
        resetsAt: "2026-12-03T13:00:00.000Z",
        rejected: false,
      },
      {
        type: "rate_limit",
        window: "weekly",
        windowMinutes: 10080,
        utilizationPct: 10,
        resetsAt: null,
        rejected: false,
      },
    ]);
  });
});

describe("prey items adopted before the rename (ADR 0018)", () => {
  it("still recognises files tagged with the old boros-catalog key", () => {
    const repo = mkdtempSync(join(tmpdir(), "boros-legacy-"));
    mkdirSync(join(repo, ".claude/rules"), { recursive: true });
    writeFileSync(
      join(repo, ".claude/rules/old.md"),
      "---\nmetadata:\n  boros-catalog: testing@1.0.0\n---\n# Old\n",
    );
    writeFileSync(
      join(repo, ".claude/rules/new.md"),
      "---\nmetadata:\n  boros-prey: adr@1.1.0\n---\n# New\n",
    );
    expect(adoptedItems(repo)).toEqual(
      new Map([
        ["testing", "1.0.0"],
        ["adr", "1.1.0"],
      ]),
    );
  });
});
