import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, report, setup, stopHeart } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";

afterEach(stopHeart);

/**
 * A heart whose fang, on a sweep card, fixes items 1 to 7 in one commit each and reports item 8 obsolete; `fixNone`
 * makes it fix nothing and report every item obsolete.
 */
function sweepCardSetup(fixNone = false) {
  return setup({
    respond: (opts, text) => {
      if (opts.level === "investigator") return approve;
      if (!opts.instructions.includes("## Sweep items") || !text.startsWith("Implement this card now"))
        return report("done", { lessons: [] });
      // The items show in the brief's acceptance criteria and in the sweep items section.
      const ids = [...new Set([...opts.instructions.matchAll(/^- #(\d+) /gm)].map((m) => Number(m[1])))];
      const fixed = fixNone ? [] : ids.filter((id) => id !== 8);
      mkdirSync(join(opts.cwd, "docs"), { recursive: true });
      for (const id of fixed) {
        writeFileSync(join(opts.cwd, `docs/page-${id}.md`), `fixed ${id}\n`);
        git(opts.cwd, "add", "-A");
        git(opts.cwd, "commit", "-qm", `docs(SWEEP-1): fix page ${id} (sweep #${id})`);
      }
      return report("done", {
        lessons: [],
        sweep: ids.map((id) =>
          fixed.includes(id)
            ? { item: id, outcome: "done" }
            : { item: id, outcome: "obsolete", reason: `page ${id} was already right` },
        ),
      });
    },
  });
}

/** Eight items of the docs area in the ledger, then the sweep pass that turns them into a sweep card. */
async function ledgerOfEight(t: ReturnType<typeof sweepCardSetup>) {
  for (let id = 1; id <= 8; id++)
    t.heart.sweep.add(
      "app",
      "APP-1",
      { title: `Stale page ${id}`, path: `docs/page-${id}.md`, detail: `page ${id} names --old` },
      { route: "sweep", decidedBy: "rule", reason: "docs", kind: "docs" },
    );
  const project = t.heart.projects.get("app");
  expect(await t.heart.sweeps.tick(project, await t.heart.cards(project))).toEqual(["SWEEP-1"]);
  return project;
}

describe("a sweep card's run (HEART-125)", () => {
  it("opens a pull request with one commit per item and a checklist mapping items to commits", async () => {
    const t = sweepCardSetup();
    const project = await ledgerOfEight(t);
    const bodies: string[] = [];
    const open = t.backend.openPullRequest.bind(t.backend);
    Object.assign(t.backend, {
      openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
        bodies.push(args[5]);
        return open(args[0], args[1], args[2]);
      },
    });
    expect(await t.heart.command("app", "bite", "SWEEP-1")).toMatch(/^Next:/);
    await t.heart.idle();
    expect(t.backend.cards.get("app/SWEEP-1")?.status).toBe("done");

    const branch = t.db.kvGet("branch:app/SWEEP-1") ?? "";
    const subjects = git(t.code, "log", "--format=%s", `main..${branch}`).trim().split("\n");
    for (let id = 1; id <= 7; id++)
      expect(subjects.filter((s) => s.includes(`(sweep #${id})`))).toHaveLength(1);

    const body = bodies[0] ?? "";
    expect(body).toContain("### Sweep checklist");
    for (let id = 1; id <= 7; id++)
      expect(body).toMatch(
        new RegExp(`- \\[x\\] #${id} Stale page ${id} .*: [0-9a-f]{12} docs\\(SWEEP-1\\)`),
      );
    expect(body).toContain("- [ ] #8 Stale page 8 (`docs/page-8.md`): obsolete, page 8 was already right");

    // The merged card's fixed items are done at the next sweep pass.
    await t.heart.sweeps.tick(project, await t.heart.cards(project));
    expect(t.heart.sweep.ofCard("app", "SWEEP-1").map((i) => i.status)).toEqual([
      ...Array(7).fill("done"),
      "obsolete",
    ]);
  });

  it("ends cancelled, without a pull request, when no item needed a fix", async () => {
    const t = sweepCardSetup(true);
    await ledgerOfEight(t);
    expect(await t.heart.command("app", "bite", "SWEEP-1")).toMatch(/^Next:/);
    await t.heart.idle();
    expect(t.backend.cards.get("app/SWEEP-1")?.status).toBe("cancelled");
    expect(
      t.backend.comments.some((c) => c.card === "SWEEP-1" && c.body.includes("Nothing left to sweep")),
    ).toBe(true);
    expect(t.heart.sweep.ofCard("app", "SWEEP-1").every((i) => i.status === "obsolete")).toBe(true);
  });
});
