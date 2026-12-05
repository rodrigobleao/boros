import { describe, expect, it } from "vitest";
import { sameProblem } from "./duplicates";

const card = (title: string, writeScope: string[]) => ({ title, writeScope });

describe("whether a finding repeats an open card", () => {
  it("matches the same problem reported against another file (FIX-12 and FIX-10)", () => {
    expect(
      sameProblem(
        { title: "Heart tests time out on a loaded machine", path: "apps/heart/package.json" },
        card("Real-git heart tests time out under load", ["apps/heart/src/heart.test.ts"]),
      ),
    ).toBe(true);
  });

  it("matches the same title in the same file", () => {
    expect(
      sameProblem({ title: "Unused import", path: "lib/a.ts" }, card("Unused import", ["lib/a.ts"])),
    ).toBe(true);
  });

  it("keeps a short, common title in another file apart: it is another problem", () => {
    expect(
      sameProblem({ title: "Unused import", path: "lib/b.ts" }, card("Unused import", ["lib/a.ts"])),
    ).toBe(false);
  });

  it("keeps different problems apart, even about the same feature", () => {
    expect(
      sameProblem(
        { title: "Architecture doc omits the create_cards tap", path: "docs/architecture.md" },
        card("plan-cards skill does not mention the create_cards tap", ["brain/skills/plan-cards/SKILL.md"]),
      ),
    ).toBe(false);
    expect(
      sameProblem(
        {
          title: "A reply to a waiting fang is not stored as a user message",
          path: "apps/heart/src/pipeline/runner.ts",
        },
        card("POST /api/chat reports success when delivery fails", ["apps/heart/src/server/app.ts"]),
      ),
    ).toBe(false);
  });

  it("keeps two problems in the same file apart", () => {
    expect(
      sameProblem({ title: "Missing test for retry", path: "lib/a.ts" }, card("Unused import", ["lib/a.ts"])),
    ).toBe(false);
  });
});
