import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { report, setup, stopHeart } from "../../test/heart-setup";
import { cardToIssue } from "../github/cards";

afterEach(stopHeart);

describe("the card of a heart problem", () => {
  it("has an issue title without an id prefix", async () => {
    const t = setup({ respond: () => report("done", { lessons: [] }) });
    const project = {
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
    };
    t.heart.projects.upsert(project);
    const titles: string[] = [];
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async (...args: Parameters<typeof create>) => {
      if (args[1].type === "fix") titles.push(cardToIssue(args[1]).title);
      return create(...args);
    };
    const e = new Error("Path is a directory");
    e.stack = `Error: Path is a directory\n    at StatusBoard.write (${join(t.paths.repo, "apps/heart/src/status/board.ts")}:102:44)`;
    await t.heart.reportProblem(e, "status files");
    await t.heart.idle();
    expect(titles).toHaveLength(1);
    expect(titles[0]).not.toMatch(/^[A-Z][A-Z0-9]*-\d+ /);
    expect(titles[0]).toContain("status files");
  });
});
