import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../settings/store";
import {
  classifyWidening,
  grantsProtected,
  heartGrants,
  isFree,
  protectedGrantNote,
  protectedPatterns,
} from "./scope-widening";

const brain = join(import.meta.dirname, "../../../../brain");
const defaults = new SettingsStore({
  defaultsFile: join(brain, "defaults.yaml"),
  userFile: "/nonexistent/settings.yaml",
  changelogFile: "/nonexistent/changelog.jsonl",
}).defaults();

const ctx = (running: Array<{ card: string; scope: string }> = [], project = "app") => ({
  repo: "web",
  protectedPatterns: protectedPatterns(defaults, project),
  running: running.map((r) => ({ card: r.card, scopes: [{ repo: "web", glob: r.scope }] })),
});

describe("sorting a widening request", () => {
  it("grants a plain path inside the repository that nothing protects or leases", () => {
    const [p] = classifyWidening(["./lib/retry.ts"], ctx());
    expect(p).toMatchObject({ path: "lib/retry.ts", outside: null, protectedBy: null, overlaps: [] });
    expect(p && isFree(p)).toBe(true);
  });

  it.each([
    [".github/workflows/ci.yml", ".github/**"],
    [".claude/rules/x.md", ".claude/**"],
    ["AGENTS.md", "**/AGENTS.md"],
    ["apps/ui/CLAUDE.md", "**/CLAUDE.md"],
    ["package.json", "**/package.json"],
    ["apps/heart/package.json", "**/package.json"],
    ["pnpm-lock.yaml", "**/pnpm-lock.yaml"],
  ])("protects %s by default", (path, pattern) => {
    expect(classifyWidening([path], ctx())[0]?.protectedBy).toBe(pattern);
  });

  it("counts a pattern with wildcards as protected", () => {
    expect(classifyWidening(["lib/**"], ctx())[0]?.protectedBy).toBe("a pattern with wildcards");
  });

  it("adds boros's own protected areas only for the boros project", () => {
    for (const path of [
      "brain/constitution.md",
      "brain/defaults.yaml",
      "apps/heart/src/sandbox/policy.ts",
      "apps/heart/src/scheduler/select.ts",
      "apps/heart/src/merge/x.ts",
      "packages/shared/src/settings.ts",
      "apps/heart/src/update/updater.ts",
    ]) {
      expect(classifyWidening([path], ctx([], "boros"))[0]?.protectedBy).not.toBeNull();
      expect(classifyWidening([path], ctx([], "app"))[0]?.protectedBy).toBeNull();
    }
  });

  it.each([
    "/etc/hosts",
    "~/x",
    "../other/x.ts",
    "src/../../x",
    ".git/config",
    ".claude/settings.local.json",
    "api:src/x.ts",
  ])("marks %s as outside the repository", (path) => {
    const [p] = classifyWidening([path], ctx());
    expect(p?.outside).not.toBeNull();
    expect(p && isFree(p)).toBe(false);
  });

  it("never grants an accepted ADR", () => {
    const [p] = classifyWidening(["docs/adr/0001-x.md"], {
      ...ctx(),
      frozen: new Set(["docs/adr/0001-x.md"]),
    });
    expect(p?.outside).toContain("write a new ADR that supersedes it");
    expect(p && isFree(p)).toBe(false);
  });

  it("accepts the card's own repository prefix", () => {
    expect(classifyWidening(["web:lib/x.ts"], ctx())[0]).toMatchObject({ path: "lib/x.ts", outside: null });
  });

  it("lists the running cards whose write scope the path overlaps", () => {
    const [p] = classifyWidening(["lib/retry.ts"], ctx([{ card: "APP-2", scope: "lib/**" }]));
    expect(p?.overlaps).toEqual(["APP-2"]);
    expect(p && isFree(p)).toBe(false);
  });

  it("ignores duplicates and values that are not strings", () => {
    expect(classifyWidening(["a.ts", "./a.ts", 3, ""], ctx()).map((p) => p.path)).toEqual(["a.ts"]);
  });
});

describe("protected paths the heart grants by itself (FIX-208)", () => {
  it("grants protected paths only when high risk needs no approval", () => {
    expect(grantsProtected([])).toBe(true);
    expect(grantsProtected(["medium"])).toBe(true);
    expect(grantsProtected(["high"])).toBe(false);
  });

  it("grants a protected path when allowed, and never otherwise", () => {
    const [p] = classifyWidening([".github/workflows/ci.yml"], ctx());
    expect(p && heartGrants(p, true)).toBe(true);
    expect(p && heartGrants(p, false)).toBe(false);
  });

  it("still grants a free path either way", () => {
    const [p] = classifyWidening(["lib/retry.ts"], ctx());
    expect(p && heartGrants(p, false)).toBe(true);
  });

  it.each([
    ["/etc/hosts", {}],
    [".claude/settings.local.json", {}],
    ["docs/adr/0001-x.md", { frozen: new Set(["docs/adr/0001-x.md"]) }],
    ["lib/**", {}],
  ])("never grants %s, even when protected paths are allowed", (path, extra) => {
    const [p] = classifyWidening([path], { ...ctx(), ...extra });
    expect(p && heartGrants(p, true)).toBe(false);
  });

  it("never grants a protected path that overlaps a running card's scope", () => {
    const [p] = classifyWidening(["package.json"], ctx([{ card: "APP-2", scope: "**" }]));
    expect(p && heartGrants(p, true)).toBe(false);
  });

  it("notes on the issue which paths are protected and why the heart granted them", () => {
    const note = protectedGrantNote(classifyWidening(["lib/a.ts", "package.json"], ctx())).join("\n");
    expect(note).toContain("package.json (**/package.json)");
    expect(note).not.toContain("lib/a.ts");
    expect(note).toContain("require no approval for high risk");
    expect(protectedGrantNote(classifyWidening(["lib/a.ts"], ctx()))).toEqual([]);
  });
});
