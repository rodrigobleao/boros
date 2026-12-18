import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { waitingOn } from "../pipeline/runner/scope";
import type { StartOptions } from "../runtimes/types";

afterEach(stopHeart);

const replanBlock = (pieces: unknown[]) =>
  `Here is the split.\n\n\`\`\`boros-replan\n${JSON.stringify({ pieces })}\n\`\`\``;

/**
 * A split card's fang keeps doing its pieces' work and stops out of scope (FIX-222): the kept card's fang is told its
 * sibling pieces, the heart restores their files rather than stopping, and a stop held only by a running card's scope
 * waits for that card instead of going to the digest.
 */
describe("a split card and the files of its sibling pieces", () => {
  async function splitThenRun(writes: Record<string, string>) {
    const fangInstructions: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (text.startsWith("Split APP-1"))
          return replanBlock([
            { title: "Piece A", acceptance: ["a works"], writeScope: ["src/a.ts"] },
            { title: "Piece B", acceptance: ["b works"], writeScope: ["src/b.ts"] },
          ]);
        if (opts.level === "investigator") return approve;
        if (opts.level === "executor") fangInstructions.push(opts.instructions ?? "");
        return report("done");
      },
      writes: (opts: StartOptions) => (opts.cwd.endsWith("APP-1") ? writes : {}),
    });
    const project = t.heart.projects.get("app");
    const card = await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    const split = await t.heart.replan(project, card, "too wide");
    expect(split.ok).toBe(true);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    const failure = async () =>
      (await t.heart.digestOf("app")).items.find((i) => i.kind === "failure" && i.ref === "APP-1");
    return {
      ...t,
      fangInstructions,
      failure,
      card: (id: string) => t.backend.cards.get(`app/${id}`),
      branch: () => t.db.kvGet("branch:app/APP-1") ?? "",
      comments: (id: string) => t.backend.comments.filter((c) => c.card === id).map((c) => c.body),
    };
  }

  it("lists the sibling pieces and their files in the kept card's next fang brief", async () => {
    const t = await splitThenRun({ "src/a.ts": "export const a = 1;\n" });
    const brief = t.fangInstructions[0] ?? "";
    expect(brief).toContain("## Sibling pieces of this card's split");
    expect(brief).toContain("- APP-2: src/b.ts");
    expect(brief).toContain("Leave those files alone");
    expect(brief).toContain("restore them to the merge base's version");
  });

  it("restores files its sibling pieces own to the merge base and goes on instead of stopping out of scope", async () => {
    const t = await splitThenRun({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 2;\n",
    });
    expect(t.card("APP-1")?.status).toBe("done");
    // The sibling test is implied (boros#1103).
    expect(t.card("APP-1")?.writeScope).toEqual(["src/a.ts", "src/a.test.ts"]);
    expect(git(t.code, "show", `${t.branch()}:src/a.ts`)).toBe("export const a = 1;\n");
    expect(() => git(t.code, "show", `${t.branch()}:src/b.ts`)).toThrow();
    expect(t.comments("APP-1").some((b) => b.startsWith("### Files of sibling pieces restored"))).toBe(true);
    expect(t.comments("APP-1").some((b) => b.includes("`out_of_scope`"))).toBe(false);
    expect(await t.failure()).toBeUndefined();
  });
});

describe("a card split after its branch already holds work (boros#1299)", () => {
  it("keeps the branch's files in the piece that inherits it, tells its fang the work is kept, and finishes on it", async () => {
    const fangInstructions: string[] = [];
    let fangRuns = 0;
    const t = setup({
      respond: (opts, text) => {
        if (text.startsWith("Split APP-1"))
          return replanBlock([
            { title: "Piece A", acceptance: ["a works"], writeScope: ["src/a.ts"] },
            { title: "Piece B", acceptance: ["b works"], writeScope: ["src/b.ts", "src/c.ts"] },
          ]);
        if (opts.level === "investigator") return approve;
        if (opts.level !== "executor") return "ok";
        fangInstructions.push(opts.instructions ?? "");
        fangRuns++;
        return fangRuns === 1 ? report("blocked", { summary: "a tool is missing" }) : report("done");
      },
      // The first run implements the whole card: a.ts and b.ts.
      writes: (opts: StartOptions): Record<string, string> =>
        opts.cwd.endsWith("APP-1") && fangRuns === 0
          ? { "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n" }
          : {},
    });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", { writeScope: ["src/a.ts", "src/b.ts", "src/c.ts"] }),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    const blocked = t.backend.cards.get("app/APP-1");
    expect(blocked?.status).toBe("blocked");
    if (!blocked) throw new Error("no card");

    const split = await t.heart.replan(project, blocked, "too wide");
    expect(split.ok).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toContain("src/b.ts");
    expect(t.backend.cards.get("app/APP-2")?.writeScope).not.toContain("src/b.ts");

    await t.heart.retryCard("app", "APP-1", "the tool is installed");
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();

    const brief = fangInstructions.at(-1) ?? "";
    expect(brief).toContain("## Work kept from before this card's split");
    expect(brief).toContain("src/a.ts, src/b.ts");
    expect(brief).toContain("- APP-2 (Piece B): src/c.ts");
    expect(brief).not.toContain("restore them to the merge base");
    const branch = t.db.kvGet("branch:app/APP-1") ?? "";
    expect(git(t.code, "show", `${branch}:src/b.ts`)).toBe("export const b = 2;\n");
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});

describe("a card whose files outside its scope only a running card holds", () => {
  const both = { "src/a.ts": "export const a = 1;\n", "lib/x.ts": "export const x = 1;\n" };
  const ready = (id: string, writeScope: string[], status: "ready" | "in_progress" = "ready") =>
    Card.parse({
      ...newCard(id, { writeScope }),
      title: `Work of ${id}`,
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status,
    });

  /** APP-1 (src/a.ts) changes lib/x.ts while APP-2, which looks running, holds lib/**. */
  async function heldByRunning(onFangTurn: () => void = () => {}) {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        onFangTurn();
        return report("done");
      },
      writes: (opts: StartOptions): Record<string, string> => (opts.cwd.endsWith("APP-1") ? both : {}),
    });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(project, ready("APP-1", ["src/a.ts"]));
    const other = await t.backend.createCard(project, ready("APP-2", ["lib/**"], "in_progress"));
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      "app",
      "APP-2",
      JSON.stringify([{ repo: "web", glob: "lib/**" }]),
      new Date().toISOString(),
    );
    const comments = () => t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
    const inDigest = async () =>
      (await t.heart.digestOf("app")).items.some((i) => i.kind === "failure" && i.ref === "APP-1");
    /** APP-2 ends: APP-1 takes its slot back. */
    const endOther = async () => {
      await t.backend.setStatus(project, other, "done");
      t.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", "app", "APP-2");
      await t.heart.tick();
      await t.heart.idle();
    };
    return { ...t, comments, inDigest, endOther };
  }

  it("waits for that card to end, then widens its scope and finishes, never going to the digest", async () => {
    const t = await heldByRunning();
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.runner.parkedCards().some((p) => p.card === "APP-1"));
    expect(t.heart.runner.parkedCards()).toEqual([{ project: "app", card: "APP-1", waitFor: ["APP-2"] }]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("in_progress");
    expect(await t.inDigest()).toBe(false);

    await t.endOther();

    const card = t.backend.cards.get("app/APP-1");
    expect(card?.status).toBe("done");
    expect(card?.writeScope).toEqual(["src/a.ts", "lib/x.ts"]);
    expect(t.comments().some((b) => b.startsWith("### boros paused this card"))).toBe(true);
    expect(t.comments().some((b) => b.includes("`out_of_scope`"))).toBe(false);
    // It waited within its run: no out_of_scope stop, so no recovery entry and no retry (ADR 0040 unchanged).
    expect(t.db.get("SELECT 1 FROM card_recovery WHERE card_id = 'APP-1'")).toBeUndefined();
    expect(await t.inDigest()).toBe(false);
  });

  it("waits the same way while boros's self-update is pending, never going to the digest", async () => {
    let holding = false;
    // The update becomes due while APP-1's fang works: from then on no new card starts.
    const t = await heldByRunning(() => {
      holding = true;
    });
    const updater = t.heart.updater;
    const real = updater.holding.bind(updater);
    updater.holding = () => holding || real();
    expect(await t.heart.command("app", "bite", "APP-1")).toMatch(/^Next:/);
    await until(() => t.heart.runner.parkedCards().some((p) => p.card === "APP-1"));
    expect(holding).toBe(true);
    expect(t.heart.runner.parkedCards()).toEqual([{ project: "app", card: "APP-1", waitFor: ["APP-2"] }]);
    expect(t.db.get("SELECT 1 FROM card_recovery WHERE card_id = 'APP-1'")).toBeUndefined();
    expect(await t.inDigest()).toBe(false);

    holding = false;
    await t.endOther();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.comments().some((b) => b.includes("`out_of_scope`"))).toBe(false);
    expect(await t.inDigest()).toBe(false);
  });

  it("lets two running cards that hold each other's files both finish: only one of them waits", async () => {
    const t = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      // Each card changes its own file and the other's.
      writes: (): Record<string, string> => both,
    });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(project, ready("APP-1", ["src/a.ts"]));
    await t.backend.createCard(project, ready("APP-2", ["lib/x.ts"]));
    await t.heart.command("app", "eat");
    await until(
      () => ["APP-1", "APP-2"].every((id) => t.backend.cards.get(`app/${id}`)?.status === "done"),
      60_000,
    );
    await t.heart.command("app", "bask");
    await t.heart.idle();

    for (const id of ["APP-1", "APP-2"]) {
      expect(t.backend.cards.get(`app/${id}`)?.status).toBe("done");
      expect([...(t.backend.cards.get(`app/${id}`)?.writeScope ?? [])].sort()).toEqual([
        "lib/x.ts",
        "src/a.ts",
      ]);
    }
    const bodies = t.backend.comments.map((c) => c.body);
    expect(bodies.some((b) => b.includes("`out_of_scope`"))).toBe(false);
    expect(bodies.filter((b) => b.startsWith("### boros paused this card")).length).toBeLessThanOrEqual(1);
    expect(t.db.get("SELECT 1 FROM card_recovery")).toBeUndefined();
    const digest = await t.heart.digestOf("app");
    expect(digest.items.filter((i) => i.kind === "failure")).toEqual([]);
  });
});

describe("waitingOn", () => {
  it("finds the cards that wait for a card directly or through other waiting cards", () => {
    const waiters = new Map([
      ["APP-2", ["APP-1"]],
      ["APP-3", ["APP-2"]],
      ["APP-4", ["APP-9"]],
    ]);
    expect([...waitingOn(waiters, "APP-1")].sort()).toEqual(["APP-2", "APP-3"]);
    expect([...waitingOn(waiters, "APP-4")]).toEqual([]);
  });
});
