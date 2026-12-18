/** A run never deletes work an earlier run added on the card's branch unless the card says so (boros#1299). */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart } from "../../../test/heart-setup";
import type { StartOptions } from "../../runtimes/types";

afterEach(stopHeart);

const BRANCH = "feat/APP-1-card-app-1";

const write = (cwd: string, file: string, text: string) => {
  mkdirSync(join(cwd, "src"), { recursive: true });
  writeFileSync(join(cwd, file), text);
};

/**
 * One card whose first run adds src/a.ts and src/b.ts and reports blocked; it is retried, and its second run deletes
 * src/b.ts and reports done. `acceptance` is the card's criteria.
 */
async function deletedOnRetry(acceptance: string[]) {
  let runs = 0;
  let headAction: unknown = null;
  const t = setup({
    respond: (opts: StartOptions) => {
      if (opts.level === "planner")
        return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
      if (opts.level === "investigator") return approve;
      runs++;
      if (runs === 1) {
        write(opts.cwd, "src/a.ts", "export const a = 1;\n");
        write(opts.cwd, "src/b.ts", "export const b = 2;\n");
        return report("blocked", { summary: "a tool is missing" });
      }
      write(opts.cwd, "src/a.ts", "export const a = 2;\n");
      if (existsSync(join(opts.cwd, "src/b.ts"))) rmSync(join(opts.cwd, "src/b.ts"));
      return report("done");
    },
  });
  const head = t.heart.head("app");
  headAction = { action: "create_cards", cards: [newCard("APP-1", { acceptance })] };
  await t.heart.chat(head.id, "do it");
  headAction = null;
  const bite = async () => {
    await t.heart.command("app", "bite");
    await t.heart.idle();
  };
  await bite();
  expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
  await t.heart.retryCard("app", "APP-1", "the tool is installed");
  await bite();
  const cause = () =>
    t.db.get<{ cause: string }>("SELECT cause FROM card_recovery WHERE card_id = 'APP-1'")?.cause;
  const comments = () => t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
  return { ...t, cause, comments };
}

describe("a run that deletes a file an earlier run added on its branch", () => {
  it("stops it with a cause naming the file instead of going to review, and keeps the file on the branch", async () => {
    const t = await deletedOnRetry(["it works"]);

    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(t.cause()).toBe("deleted_work");
    const stop =
      t
        .comments()
        .filter((b) => b.startsWith("### boros stopped this card"))
        .at(-1) ?? "";
    expect(stop).toContain("`deleted_work`");
    expect(stop).toContain("src/b.ts");
    // It never reached review: no reviewer session was started for the card.
    expect(t.db.get("SELECT 1 FROM sessions WHERE card_id = 'APP-1' AND kind = 'chew'")).toBeUndefined();
    // The earlier work is given back on the branch; this run's own change stays.
    expect(git(t.code, "show", `${BRANCH}:src/b.ts`)).toBe("export const b = 2;\n");
    expect(git(t.code, "show", `${BRANCH}:src/a.ts`)).toBe("export const a = 2;\n");
  });

  it("goes on when the card says to delete the file", async () => {
    const t = await deletedOnRetry(["src/b.ts is removed"]);

    expect(t.cause()).not.toBe("deleted_work");
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});
