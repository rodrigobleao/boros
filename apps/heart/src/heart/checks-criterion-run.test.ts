import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

describe("an already-satisfied card with a merge-gate criterion", () => {
  async function run(acceptance: string[], alreadyDone: unknown) {
    const checked: string[] = [];
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner") return "ok";
        if (opts.level === "investigator") {
          if (!opts.instructions.includes("You are the boros review verifier")) return approve;
          checked.push(opts.instructions);
          const findings = [{ finding: 1, confirmed: true, why: "it is there" }];
          return `\`\`\`boros-verification\n${JSON.stringify({ findings })}\n\`\`\``;
        }
        return report("done", { alreadyDone });
      },
    });
    const card = { ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" };
    await env.backend.createCard(env.heart.projects.get("app"), Card.parse({ ...card, acceptance }));
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    const status = (await env.heart.cards(env.heart.projects.get("app")))[0]?.status;
    return { ...env, status, checked };
  }

  it("is done without evidence for 'The project's checks pass.'", async () => {
    const t = await run(
      ["it works", "The project's checks pass."],
      [{ criterion: 1, evidence: "README.md:1" }],
    );

    expect(t.status).toBe("done");
    expect(t.checked.join("\n")).not.toContain("Criterion 2 already holds");
  });

  it("still stops as no_changes when only the merge-gate criterion is claimed", async () => {
    const t = await run(["it works", "CI is green."], []);

    expect(t.status).toBe("blocked");
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("no_changes");
  });
});
