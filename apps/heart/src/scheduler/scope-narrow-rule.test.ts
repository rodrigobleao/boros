import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { firstLines, ruleNarrowing } from "./scope-narrow-rule";

const card = (text: { title?: string; description?: string; acceptance?: string[] } = {}) => ({
  id: "FIX-234",
  title: text.title ?? "Pace the sessions",
  description: text.description ?? "",
  acceptance: text.acceptance ?? ["works"],
});

describe("narrowing a folder by rule (FIX-234)", () => {
  const scheduler = {
    glob: "apps/heart/src/scheduler/**",
    members: [
      "apps/heart/src/scheduler/scope-refresh.ts",
      "apps/heart/src/scheduler/select.ts",
      "apps/heart/src/scheduler/queue-holders.ts",
    ],
  };

  it("narrows to the one file whose name the card's text gives, with spaces for its dashes", () => {
    const r = ruleNarrowing(card({ description: "The queue holders keep cards waiting." }), scheduler);
    expect(r).toEqual({
      member: "apps/heart/src/scheduler/queue-holders.ts",
      why: "the card's text names queue-holders",
    });
  });

  it("narrows to the card's own changelog fragment", () => {
    const family = {
      glob: "brain/changelog.d/**",
      members: [
        "brain/changelog.d/FIX-200.md",
        "brain/changelog.d/FIX-234.md",
        "brain/changelog.d/HEART-1.md",
      ],
    };
    expect(ruleNarrowing(card(), family)?.member).toBe("brain/changelog.d/FIX-234.md");
  });

  it("narrows to the ADR the card cites by number", () => {
    const family = {
      glob: "docs/adr/**",
      members: ["docs/adr/0061-releases.md", "docs/adr/0062-early-integration.md", "docs/adr/0063-x.md"],
    };
    expect(ruleNarrowing(card({ description: "As ADR 62 says, rebase first." }), family)).toEqual({
      member: "docs/adr/0062-early-integration.md",
      why: "the card cites ADR 62",
    });
  });

  it("decides nothing when the text points at none, or at more than one, of the files", () => {
    expect(ruleNarrowing(card(), scheduler)).toBeNull();
    expect(
      ruleNarrowing(card({ description: "select and scope refresh both change" }), scheduler),
    ).toBeNull();
  });

  it("never reads a short or generic file name as named", () => {
    const family = { glob: "src/**", members: ["src/index.ts", "src/a.ts", "src/b.ts"] };
    expect(ruleNarrowing(card({ description: "Export it from the index, as a" }), family)).toBeNull();
  });

  it("matches a repository-prefixed member by its path", () => {
    const family = { glob: "web:src/**", members: ["web:src/billing.ts", "web:src/cart.ts"] };
    expect(ruleNarrowing(card({ title: "Billing totals" }), family)?.member).toBe("web:src/billing.ts");
  });
});

describe("the first lines a narrowing reads (FIX-234)", () => {
  it("reads the head of a file, and nothing for a file that is gone", () => {
    const repo = tempDir("narrow-rule");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/a.ts"), Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"));
    expect(firstLines(repo, "app:src/a.ts", 3)).toBe("line 0\nline 1\nline 2");
    expect(firstLines(repo, "src/gone.ts")).toBeNull();
  });
});
