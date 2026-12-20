import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canTransition, PROPOSAL_STATES } from "@boros/shared";
import { describe, expect, it } from "vitest";

describe("the proposal states ADR", () => {
  const dir = join(__dirname, "../../../../docs/adr");
  const file = readdirSync(dir).find((f) => f.endsWith("-analysis-proposal-states.md")) ?? "";
  const adr = readFileSync(join(dir, file), "utf8");
  const documented = new Map<string, string[]>();
  for (const m of adr.matchAll(/^- `(\w+)` → (.+)$/gm))
    documented.set(
      m[1] ?? "",
      [...(m[2] ?? "").replace(/\([^)]*\)/g, "").matchAll(/`(\w+)`/g)].map((x) => x[1] ?? ""),
    );

  it("lists exactly the transitions the code allows", () => {
    for (const from of PROPOSAL_STATES)
      for (const to of PROPOSAL_STATES)
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(documented.get(from)?.includes(to) ?? false);
  });
});
