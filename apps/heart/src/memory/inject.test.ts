import type { MemoryItem } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Instructions } from "../sessions/instructions";
import { buildMemorySection, MEMORY_LIMIT } from "./inject";

const item = (name: string, updated: string, body = "b"): MemoryItem => ({
  name,
  description: `about ${name}`,
  scope: "global",
  type: "preference",
  created: updated,
  updated,
  body,
});

describe("buildMemorySection", () => {
  it("lists an index and each item's text", () => {
    const { text, left } = buildMemorySection([item("terse", "2026-12-01T00:00:00Z", "Be terse.")]);
    expect(text).toContain("- [terse](global) — about terse");
    expect(text).toContain("Be terse.");
    expect(left).toEqual([]);
  });

  it("keeps the most recently updated items that fit and names the ones left out", () => {
    const big = "x".repeat(5000);
    const { text, left } = buildMemorySection([
      item("old", "2026-01-01T00:00:00Z", big),
      item("new", "2026-12-01T00:00:00Z", big),
    ]);
    expect(text).toContain("### new");
    expect(text).not.toContain("### old");
    expect(left).toEqual(["global/old"]);
    expect(text.length).toBeLessThanOrEqual(MEMORY_LIMIT);
  });

  it("never writes more than the limit, scope labels included", () => {
    const many = Array.from({ length: 60 }, (_, n) =>
      item(`item-${n}`, `2026-12-01T00:00:${String(n).padStart(2, "0")}Z`, "y".repeat(200)),
    );
    expect(buildMemorySection(many).text.length).toBeLessThanOrEqual(MEMORY_LIMIT);
  });

  it("is empty with no items", () => {
    expect(buildMemorySection([]).text).toBe("");
  });
});

describe("Instructions memory", () => {
  const project = { slug: "app", name: "App", repos: [] } as never;
  const i = new Instructions("/nonexistent");
  const memory = "## Memory\nM";
  it("puts memory in head and global instructions", () => {
    expect(
      i.head(
        project,
        {
          interview: { maxQuestionsPerRound: 1 },
          cards: { defaultTokenBudget: 1 },
          quality: { approvalRisks: [] },
        } as never,
        "c",
        memory,
      ),
    ).toContain(memory);
    expect(i.global([], memory)).toContain(memory);
  });
  it("leaves fang, research, chew, verify and rescue without memory", () => {
    for (const text of [
      i.fang("brief"),
      i.research("brief"),
      i.chew("brief", "diff"),
      i.verify("brief", "diff", "f"),
      i.rescue(project, "goal", "/logs"),
    ])
      expect(text).not.toContain("## Memory");
  });
});
