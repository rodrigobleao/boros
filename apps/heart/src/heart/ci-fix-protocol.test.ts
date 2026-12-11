import { appendFileSync, cpSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, brain, newCard, replaceHeart, report, setup, stopHeart } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Heart } from "../heart";

afterEach(stopHeart);

describe("CI fix protocol", () => {
  it("is read from the brain the heart's paths name", async () => {
    const other = tempDir("other-brain");
    cpSync(brain, other, { recursive: true });
    appendFileSync(join(other, "protocols", "ci-fix.md"), "\nFollow the other brain.\n");
    const t = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    stopHeart();
    const heart = new Heart({ ...t.heart.d, paths: { ...t.paths, brain: other } });
    replaceHeart(heart);
    await t.backend.createCard(
      heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    t.backend.checkStates = ["failure", "success"];
    t.backend.jobRuns = [
      [{ id: 1, name: "test", sha: "a".repeat(40), conclusion: "failure" }],
      [{ id: 2, name: "test", sha: "b".repeat(40), conclusion: "success" }],
    ];

    await heart.command("app", "bite", "APP-1");
    await heart.idle();

    const asked = t.fake.messages.find((m) => m.text.includes("CI failed on the pull request at commit"));
    expect(asked?.text).toContain("Follow the other brain.");
  });
});
