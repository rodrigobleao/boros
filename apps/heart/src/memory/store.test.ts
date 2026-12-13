import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryStore } from "./store";

function setup() {
  const repo = tempDir("memory");
  const onWrite = vi.fn();
  let n = 0;
  const store = new MemoryStore(repo, onWrite, () => new Date(Date.UTC(2026, 11, 13, 0, 0, n++)));
  return { repo, onWrite, store };
}

describe("MemoryStore", () => {
  it("stores a global item as memory/global/<name>.md with frontmatter", () => {
    const { repo, store } = setup();
    store.write("global", {
      name: "terse",
      description: "Keep answers short",
      type: "preference",
      body: "Be terse.",
      source: "chat-1",
    });
    const text = readFileSync(join(repo, "memory/global/terse.md"), "utf8");
    expect(text).toMatch(/^---\nname: terse\n/);
    expect(text).toContain("scope: global");
    expect(text).toContain("type: preference");
    expect(text).toContain("source: chat-1");
    expect(text).toContain("Be terse.");
  });

  it("stores a project item under memory/projects/<slug>", () => {
    const { repo, store } = setup();
    store.write({ project: "boros" }, { name: "no-merge", description: "d", type: "rule", body: "b" });
    expect(existsSync(join(repo, "memory/projects/boros/no-merge.md"))).toBe(true);
    expect(store.list({ project: "boros" }).items[0]?.scope).toBe("project:boros");
    expect(store.projects()).toEqual(["boros"]);
  });

  it("keeps a MEMORY.md index with one line per item", () => {
    const { repo, store } = setup();
    store.write("global", { name: "a", description: "first", type: "fact", body: "x" });
    store.write("global", { name: "b", description: "second", type: "fact", body: "y" });
    const lines = readFileSync(join(repo, "memory/global/MEMORY.md"), "utf8").trim().split("\n");
    expect(lines).toEqual(["- [a](a.md) — first", "- [b](b.md) — second"]);
    store.remove("global", "a");
    expect(readFileSync(join(repo, "memory/global/MEMORY.md"), "utf8").trim().split("\n")).toEqual([
      "- [b](b.md) — second",
    ]);
  });

  it("schedules the settings auto-commit on every write and removal", () => {
    const { onWrite, store } = setup();
    store.write("global", { name: "a", description: "d", type: "fact", body: "x" });
    store.remove("global", "a");
    expect(onWrite).toHaveBeenCalledTimes(2);
  });

  it("keeps created and moves updated when an item is rewritten", () => {
    const { store } = setup();
    const first = store.write("global", { name: "a", description: "d", type: "fact", body: "x" });
    const second = store.write("global", { name: "a", description: "d", type: "fact", body: "z" });
    expect(second.created).toBe(first.created);
    expect(second.updated).not.toBe(first.updated);
  });

  it("skips and reports an invalid file without throwing", () => {
    const { repo, store } = setup();
    store.write("global", { name: "good", description: "d", type: "fact", body: "x" });
    writeFileSync(join(repo, "memory/global/bad.md"), "no frontmatter");
    writeFileSync(join(repo, "memory/global/worse.md"), "---\nname: worse\ntype: nonsense\n---\nbody");
    const { items, problems } = store.list("global");
    expect(items.map((i) => i.name)).toEqual(["good"]);
    expect(problems.map((p) => p.file.split("/").pop())).toEqual(["bad.md", "worse.md"]);
  });

  it("rejects an unsafe name or project slug", () => {
    const { store } = setup();
    expect(() => store.write("global", { name: "../x", description: "d", type: "fact", body: "" })).toThrow();
    expect(() =>
      store.write({ project: "../x" }, { name: "x", description: "d", type: "fact", body: "" }),
    ).toThrow();
  });
});
