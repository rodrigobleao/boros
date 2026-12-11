import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { type CiInspection, inspectionFrom } from "../ci/classify";

afterEach(stopHeart);

/** A recorded GitHub answer about a commit's CI (test/fixtures/ci), optionally started at another time. */
const recorded = (name: string, startedAt?: string): CiInspection => {
  const i = inspectionFrom(
    JSON.parse(readFileSync(join(import.meta.dirname, `../../test/fixtures/ci/${name}.json`), "utf8")),
  );
  return startedAt ? { ...i, startedAt } : i;
};

const shipFast = (id: string) =>
  setup(
    {
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard(id)] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    },
    undefined,
    { ciProbeMs: 0 },
  );

describe("CI that did not run (FIX-97)", () => {
  it("never blocks a card whose CI did not run: one incident, and it merges once jobs start again", async () => {
    const t = shipFast("APP-1");
    const branch = "feat/APP-1-card-app-1";
    t.backend.checkStates = ["failure"];
    t.backend.ciRecords.set(branch, recorded("billing"));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.ciHealth.waiting("app/APP-1"));
    expect(t.heart.ciHealth.incident("app")?.kind).toBe("infrastructure");
    expect(t.backend.cards.get("app/APP-1")?.status).not.toBe("blocked");
    const incidents = () => t.heart.notifier.list().filter((n) => n.title.includes("CI did not run"));
    expect(incidents()).toHaveLength(1);
    expect(incidents()[0]?.body).toContain("Billing and plans");

    // Billing fixed: GitHub starts the jobs of the next run.
    t.backend.ciRecords.set(branch, recorded("pending", new Date(Date.now() + 60_000).toISOString()));
    t.backend.checkStates = ["success"];
    await t.heart.ciHealth.probe(t.heart.projects.list());
    await t.heart.idle();
    expect(t.heart.ciHealth.incident("app")).toBeNull();
    expect(t.backend.reruns).toContain(branch);
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.comments.some((c) => c.body.includes("boros stopped this card"))).toBe(false);
    expect(incidents()).toHaveLength(1);
  });

  it("does not call main red when its CI did not run: no critical fix is filed", async () => {
    const t = shipFast("APP-1");
    const remote = join(t.root, "origin.git");
    git(t.root, "init", "-q", "--bare", "-b", "main", remote);
    git(t.code, "remote", "add", "origin", remote);
    git(t.code, "push", "-q", "origin", "main");
    const head = git(t.code, "rev-parse", "HEAD").trim();
    t.backend.refCheck = () => "failure";
    t.backend.ciRecords.set(head, recorded("billing"));
    const project = t.heart.projects.get("app");
    const repo = project?.repos[0];
    if (!project || !repo) throw new Error("no project");
    await t.heart.observeMain(project, repo);
    expect(t.heart.mainHealth.get("app", repo.name).phase).toBe("green");
    expect(t.backend.refReruns).toEqual([]);
    expect([...t.backend.cards.values()].filter((c) => c.priorityCritical)).toEqual([]);
  });
});
