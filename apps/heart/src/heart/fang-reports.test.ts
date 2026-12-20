import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { cardToIssue } from "../github/cards";
import type { Heart } from "../heart";

afterEach(stopHeart);

describe("problems a fang finds outside its scope", () => {
  const finding = (path: string, title = "Unused import") => ({
    title,
    path,
    detail: `biome: unused import in ${path}`,
  });

  function findingsSetup(findings: unknown[]) {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [], findings });
      },
      writes: { "src/a.ts": "a\n" },
    });
    return t;
  }

  it("files a follow-up card whose issue title has no id prefix", async () => {
    const t = findingsSetup([finding("lib/shell.ts")]);
    const titles: string[] = [];
    const create = t.backend.createCard.bind(t.backend);
    t.backend.createCard = async (...args: Parameters<typeof create>) => {
      if (args[1].type === "fix") titles.push(cardToIssue(args[1]).title);
      return create(...args);
    };
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(titles).toEqual(["Unused import"]);
  });

  it("become ready FIX cards scoped to the file, linked to the card that found them", async () => {
    const t = findingsSetup([
      finding("lib/shell.ts"),
      finding("src/inside.ts"), // inside the card's own scope: the fang fixes it
      finding("../etc/passwd"), // not a plain path
      { title: "no path" }, // invalid: ignored, the report still counts
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({
      title: "Unused import",
      type: "fix",
      status: "ready",
      writeScope: ["lib/shell.ts"],
      acceptance: [
        "biome: unused import in lib/shell.ts",
        "Only lib/shell.ts changes.",
        "The project's checks pass.",
      ],
    });
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
    expect(
      t.backend.comments.some(
        (c) => c.card === "APP-1" && c.body.includes("FIX-1 Unused import (lib/shell.ts)"),
      ),
    ).toBe(true);
    expect(t.backend.comments.some((c) => c.card === "FIX-1" && c.body.includes("Found by APP-1"))).toBe(
      true,
    );
  });

  it("are not created again for the same problem in another file; the open card hears of it", async () => {
    const t = findingsSetup([
      finding("apps/heart/src/heart.test.ts", "Real-git heart tests time out under load"),
      finding("apps/heart/package.json", "Heart tests time out on a loaded machine"),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
    expect(
      t.backend.comments.some(
        (c) =>
          c.card === "FIX-1" &&
          c.body.includes("Also found by APP-1") &&
          c.body.includes("apps/heart/package.json"),
      ),
    ).toBe(true);
  });

  it("wait for the card that found them: they may need its changes", async () => {
    const t = findingsSetup([finding("lib/shell.ts")]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/FIX-1")?.dependsOn).toEqual(["APP-1"]);
  });

  it("are not created twice while the first card is still open", async () => {
    const t = findingsSetup([finding("lib/shell.ts"), finding("lib/shell.ts")]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
  });
});

describe("findings the fang judges against the open cards", () => {
  const FOUND = {
    title: "Real-git heart tests time out under load",
    path: "lib/slow.test.ts",
    detail: "vitest: 5 s timeout hit in 3 tests while load average was 80",
  };
  /** APP-1 runs and finds FOUND; APP-2 is open, worded so that no two of its words match FOUND's title. */
  function judgeSetup(answer: string) {
    const asked: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [
              newCard("APP-1"),
              newCard("APP-2", { title: "Suite flakes when the CPU is busy", writeScope: ["lib/other/**"] }),
            ],
          })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (text.includes("boros-duplicates")) {
          asked.push(text);
          return answer;
        }
        return report("done", { lessons: [], findings: [FOUND] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    return { ...t, asked };
  }
  const fixCards = (t: ReturnType<typeof judgeSetup>) =>
    [...t.backend.cards.keys()].filter((k) => k.includes("FIX"));

  it("files a finding the fang judges the same problem as an open card as a comment on it", async () => {
    const t = judgeSetup('```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": "APP-2"}]}\n```');
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(t.asked[0]).toContain("APP-2 Suite flakes when the CPU is busy");
    expect(t.asked[0]).toContain("1. Real-git heart tests time out under load (lib/slow.test.ts)");
    expect(fixCards(t)).toEqual([]);
    expect(
      t.backend.comments.some(
        (c) =>
          c.card === "APP-2" && c.body.includes("Also found by APP-1") && c.body.includes("lib/slow.test.ts"),
      ),
    ).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("opens a card for a finding the fang judges new", async () => {
    const t = judgeSetup('```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": null}]}\n```');
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
  });

  it("ignores a duplicate that names no open card", async () => {
    const t = judgeSetup('```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": "APP-9"}]}\n```');
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
  });

  it("falls back to comparing titles when the fang gives no valid answer", async () => {
    const t = judgeSetup("I am not sure.");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fixCards(t)).toEqual(["app/FIX-1"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});

describe("CI on the pull request", () => {
  const ship = (id: string) =>
    setup({
      respond: (opts) =>
        opts.level === "planner"
          ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard(id)] })}\n\`\`\``
          : opts.level === "investigator"
            ? approve
            : report("done"),
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    });

  it("runs CI again when it was cancelled before running, then merges", async () => {
    const t = ship("APP-1");
    t.backend.checkStates = ["cancelled", "pending", "success"];
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.reruns).toEqual(["feat/APP-1-card-app-1"]);
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("blocks the card when CI keeps being cancelled", async () => {
    const t = ship("APP-1");
    t.backend.checkStates = ["cancelled", "cancelled", "cancelled"];
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.reruns).toHaveLength(2);
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain("CI was cancelled 3 times");
  });
});

describe("a fang asking to widen its write scope", () => {
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
  const judgement = (answer: Record<string, unknown>) =>
    `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({ answers: [{ id: "q", ...answer }] })}\n\`\`\``;
  const grantIt = {
    verdict: "decide",
    choice: "Grant",
    rationale: "the card cannot pass without it",
    confidence: "high",
    reversalCost: "low",
    door: "two-way",
  };

  /**
   * APP-1 (scope src/**) asks `asks` times to widen its scope with `paths`, then finishes. `judge` answers the
   * judge's turns; without one the judge gives no verdict, which leaves the widening to the user's tap.
   */
  function scopeSetup(
    paths: string[] = ["package.json"],
    judge?: (text: string) => string,
    opts: { asks?: number; cards?: unknown[] } = {},
  ) {
    const heard: string[] = [];
    const judgeHeard: string[] = [];
    const asks = opts.asks ?? 1;
    const t = setup({
      respond: (o, text) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: opts.cards ?? [newCard("APP-1")] })}\n\`\`\``;
        if (isJudge(o)) {
          judgeHeard.push(text);
          return judge?.(text) ?? "No verdict.";
        }
        if (o.level === "investigator") return approve;
        heard.push(text);
        return heard.length <= asks
          ? report("needs_decision", {
              lessons: [],
              question: `The tested helper belongs in ${paths.join(", ")}, outside my scope. May I add it?`,
              scope: paths,
            })
          : report("done", { lessons: [] });
      },
      // The fang writes inside its scope and the files it asks for.
      writes: {
        "src/a.ts": "a\n",
        ...Object.fromEntries(
          paths.filter((p) => !p.startsWith("..")).map((p) => [p, "export const x = 1;\n"]),
        ),
      },
    });
    const statuses: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") statuses.push(m.status);
    });
    return { ...t, heard, judgeHeard, statuses };
  }

  it("widens a free path inside the repository at once, without asking anyone", async () => {
    const t = scopeSetup(["lib/retry.ts"]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.heard[1]).toContain("now also includes: lib/retry.ts");
    expect(t.judgeHeard).toEqual([]);
    expect(t.statuses).not.toContain("needs_decision");
    expect(t.heart.notifier.list().map((n) => n.event)).not.toContain("card.needs_decision");
    const card = t.backend.cards.get("app/APP-1");
    expect(card?.writeScope).toEqual(["src/**", "lib/retry.ts"]);
    expect(card?.status).toBe("done");
    const comment = t.backend.comments.find((c) => c.body.includes("Write scope widened"))?.body;
    expect(comment).toContain("granted by the heart");
    expect(comment).toContain("The tested helper belongs in lib/retry.ts");
  });

  it("leases the widened paths, so the scheduler keeps overlapping cards apart", async () => {
    const t = scopeSetup(["lib/retry.ts"]);
    const leases: string[][] = [];
    // Read while the card runs: the widening's comment is posted once the lease holds the new paths.
    const comment = t.backend.comment.bind(t.backend);
    t.backend.comment = async (project, card, body) => {
      if (body.includes("Write scope widened"))
        leases.push(t.heart.leases().find((l) => l.card === "APP-1")?.scopes ?? []);
      await comment(project, card, body);
    };
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(leases).toEqual([["web:src/**", "web:lib/retry.ts"]]);
  });

  it("shows the reviewer the files outside the original scope and asks a comment on each", async () => {
    const t = scopeSetup(["lib/retry.ts"]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    const chew = t.fake.sessions.find((o) => o.level === "investigator" && !isJudge(o));
    expect(chew?.instructions).toContain("- Write scope: src/**, lib/retry.ts");
    expect(chew?.instructions).toContain("## Files outside the card's original write scope");
    expect(chew?.instructions).toContain("original scope: src/**");
    expect(chew?.instructions).toContain("must comment on each");
    expect(chew?.instructions).toContain("- lib/retry.ts");
    expect(chew?.instructions).not.toContain("- src/a.ts");
  });

  it("gives the reviewer no such list when the scope was never widened", async () => {
    const t = setup({
      respond: (o) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        return o.level === "investigator" ? approve : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    const chew = t.fake.sessions.find((o) => o.level === "investigator");
    expect(chew?.instructions).not.toContain("## Files outside the card's original write scope");
  });

  it("has the judge decide a protected path, and widens it when the judge grants it", async () => {
    const t = scopeSetup(["package.json"], () => judgement(grantIt));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.judgeHeard[0]).toContain("package.json: protected (**/package.json)");
    expect(t.heard[1]).toContain("judge granted it");
    expect(t.statuses).not.toContain("needs_decision");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "package.json"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.comments.some((c) => c.body.includes("decided by the judge"))).toBe(true);
    expect(t.heart.decisions.list("app", "APP-1")[0]).toMatchObject({ kind: "write-scope", origin: "judge" });
  });

  it("grants a protected path by itself when high risk needs no approval, and makes the card high risk (FIX-208)", async () => {
    const t = scopeSetup(["package.json"], () => judgement(grantIt));
    t.settings.update({ quality: { approvalRisks: [] } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.judgeHeard).toEqual([]);
    expect(t.heard[1]).toContain("now also includes: package.json");
    const card = t.backend.cards.get("app/APP-1");
    expect(card?.writeScope).toEqual(["src/**", "package.json"]);
    expect(card?.risk).toBe("high");
    expect(card?.status).toBe("done");
    const comment = t.backend.comments.find((c) => c.body.includes("Write scope widened"))?.body;
    expect(comment).toContain("granted by the heart");
    expect(comment).toContain("**Protected:** package.json (**/package.json)");
    expect(comment).toContain("require no approval for high risk");
  });

  it("still has the judge decide a protected pattern with wildcards when approval is not required", async () => {
    const t = scopeSetup(["lib/**"], () => judgement({ verdict: "deny", why: "too wide" }));
    t.settings.update({ quality: { approvalRisks: [] } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.judgeHeard[0]).toContain("lib/**: protected (a pattern with wildcards)");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
  });

  it("applies the protected patterns a project adds in its settings", async () => {
    const t = scopeSetup(["lib/retry.ts"], () => judgement({ verdict: "deny", why: "lib is frozen" }));
    t.settings.update({ scope: { projects: { app: ["lib/**"] } } });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.judgeHeard[0]).toContain("lib/retry.ts: protected (lib/**)");
    expect(t.heard[1]).toContain("lib is frozen");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
  });

  it("never grants a path outside the repository, whatever the judge chooses", async () => {
    const t = scopeSetup(["../other/x.ts"], () => judgement(grantIt));
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heard.length >= 2);
    expect(t.judgeHeard[0]).toContain("../other/x.ts: it leaves the repository");
    expect(t.judgeHeard[0]).not.toContain("Grant:");
    expect(t.heard[1]).toContain("follow-up card");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });

  it("lets the judge hand a change that overlaps a running card's scope to that card", async () => {
    const t = scopeSetup(
      ["lib/retry.ts"],
      () =>
        judgement({
          ...grantIt,
          choice: "Hand the change to APP-2",
          rationale: "APP-2 owns lib",
        }),
      { cards: [newCard("APP-1"), newCard("APP-2", { writeScope: ["lib/**"] })] },
    );
    await createCards(t.heart, []);
    t.db.run(
      `INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-2', '${JSON.stringify([{ repo: "web", glob: "lib/**" }])}', '2026-01-01')`,
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heard.length >= 2);
    expect(t.judgeHeard[0]).toContain("overlaps the write scope of running card APP-2");
    expect(t.judgeHeard[0]).toContain("Hand the change to APP-2");
    expect(t.judgeHeard[0]).toContain("Leave it to a follow-up card");
    expect(t.heard[1]).toContain("handed this change to APP-2");
    const handed = t.backend.comments.find((c) => c.body.includes("A change handed over from APP-1"));
    expect(handed?.card).toBe("APP-2");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });

  it("waits for the user's tap after the judge denied 3 widenings of the card", async () => {
    const t = scopeSetup(["package.json"], () => judgement({ verdict: "deny", why: "not needed" }), {
      asks: 4,
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() =>
      t.heart.listPendingActions().some((a) => a.summary.includes("Widen APP-1's write scope")),
    );
    expect(t.judgeHeard).toHaveLength(3);
    expect(t.heard[3]).toContain("waits for the user's tap");
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });

  it("asks the user's tap when the judge gives no verdict, then the card finishes with the new files", async () => {
    const t = scopeSetup();
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() =>
      t.heart.listPendingActions().some((a) => a.summary.includes("Widen APP-1's write scope")),
    );
    const pending = t.heart.listPendingActions().find((a) => a.summary.includes("Widen APP-1's write scope"));
    expect(pending).toMatchObject({ confirm: "tap" });
    expect(pending?.sessionId).toBe(t.heart.runner.fangOf("app", "APP-1"));
    expect(pending?.sessionId).toBeTruthy();
    expect(pending?.summary).toContain("package.json");
    const asked = t.heart.notifier.list().find((n) => n.event === "card.needs_decision");
    expect(asked?.body).toContain("May I add it?");
    expect(asked?.body).toContain("package.json");
    await t.heart.approveAction(pending?.id ?? "");
    await t.heart.idle();
    expect(t.heard[1]).toContain("now also includes: package.json");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "package.json"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.backend.comments.some((c) => c.body.includes("approved by the user"))).toBe(true);
  });

  it("keeps the issue in progress when the scope is widened while the fang works", async () => {
    const t = scopeSetup();
    const written: string[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (project, card) => {
      written.push(card.status);
      await update(project, card);
    };
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.listPendingActions().length > 0);
    await t.heart.approveAction(t.heart.listPendingActions()[0]?.id ?? "");
    await t.heart.idle();
    expect(written).toEqual(["in_progress"]);
  });

  it("never widens it from a chat answer", async () => {
    const t = scopeSetup();
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await until(() => t.heart.listPendingActions().length > 0);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    await t.heart.chat(fang, "1");
    await t.heart.idle();
    expect(t.heard[1]).toContain("Your write scope was not widened");
    expect(t.heart.listPendingActions()).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**"]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
  });
});

describe("a card whose fang finishes past its token budget", () => {
  it("goes on to review and merge instead of asking the user for more budget", async () => {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { tokenBudget: 100 })] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });
});

describe("a card that passes its token budget while its fang still asks (the FIX-28 sequence)", () => {
  // The fake agent reports 150 tokens per turn so far: a budget of 100 is passed on the first turn, the budget
  // extended there (150 used + 100 more) on the second.
  function overBudget(turns: Array<Record<string, unknown> & { status: string }>) {
    const heard: string[] = [];
    const t = setup({
      respond: (o, text) => {
        if (o.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { tokenBudget: 100 })] })}\n\`\`\``;
        if (o.level === "investigator") return approve;
        heard.push(text);
        const { status, ...extra } = turns[heard.length - 1] ?? { status: "done" };
        return report(status, { lessons: [], decisions: [], ...extra });
      },
      writes: { "src/a.ts": "a\n", "lib/retry.ts": "export const x = 1;\n" },
    });
    return { ...t, heard };
  }
  const widening = {
    status: "needs_decision",
    question: "The tested helper belongs in lib/retry.ts. May I add it?",
    scope: ["lib/retry.ts"],
  };
  const needsYou = (h: Heart) =>
    h.notifier
      .list()
      .filter((n) => ["card.needs_decision", "card.research_request", "card.one_way_door"].includes(n.event));
  const bite = async (t: ReturnType<typeof overBudget>) => {
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
  };

  it("grants the write-scope request at once and finishes without asking the user", async () => {
    const t = overBudget([widening]);
    await bite(t);
    await t.heart.idle();
    expect(t.heard[1]).toContain("now also includes: lib/retry.ts");
    expect(needsYou(t.heart)).toEqual([]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("records the automatic extension in the digest until the user acknowledges it", async () => {
    const t = overBudget([widening]);
    await bite(t);
    await t.heart.idle();
    await t.heart.digestOf("app");
    const item = (await t.heart.digestOf("app")).items.find((i) => i.ref === "budget:APP-1");
    expect(item).toMatchObject({ kind: "action", card: "APP-1", verbs: [] });
    expect(item?.detail).toContain("from 100 to 250 tokens");
  });

  it("blocks the card with the cause and the fang's question on the second overrun", async () => {
    const t = overBudget([
      widening,
      { status: "needs_decision", question: "Which database?", options: ["sqlite", "postgres"] },
    ]);
    await bite(t);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(needsYou(t.heart)).toEqual([]);
    const why = t.backend.comments.find((c) => c.body.includes("boros stopped this card"))?.body;
    expect(why).toContain("Token budget exhausted twice");
    expect(why).toContain("Which database?");
    expect(why).toContain("2. postgres");
  });

  it("stores the second overrun as budget_exhausted and never retries it automatically", async () => {
    const t = overBudget([widening, { status: "needs_decision", question: "Which database?" }]);
    await bite(t);
    await t.heart.idle();
    const why = t.backend.comments.find((c) => c.body.includes("boros stopped this card"))?.body;
    expect(why).toContain("**Cause:** `budget_exhausted`");
    expect(why).toContain("No automatic retry");
    expect(t.heart.recovery.get("app", "APP-1")).toMatchObject({ cause: "budget_exhausted", dueAt: null });
  });

  it("still grants a free write-scope request that arrives with the second overrun, for the retry", async () => {
    const t = overBudget([{ status: "needs_decision", question: "Go on?", irreversible: true }, widening]);
    await bite(t);
    await until(() => needsYou(t.heart).length > 0);
    await t.heart.chat(t.heart.runner.fangOf("app", "APP-1") ?? "", "yes");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(["src/**", "lib/retry.ts"]);
  });

  it("notifies the fang's own question and every option, however long", async () => {
    const question = `Drop the old table now? ${"It holds the legacy rows. ".repeat(20)}`.trim();
    const t = overBudget([
      { status: "needs_decision", question, options: ["drop it", "keep it"], irreversible: true },
    ]);
    await bite(t);
    await until(() => needsYou(t.heart).length > 0);
    const [note] = needsYou(t.heart);
    expect(note?.event).toBe("card.one_way_door");
    expect(note?.body).toContain(question);
    expect(note?.body).toContain("1. drop it\n2. keep it");
    expect(note?.body).not.toContain("Token budget");
    t.heart.runner.cancel("app", "APP-1", "test over");
    await t.heart.idle();
  });
});

describe("findings about a file that changed on main since the card started", () => {
  it("do not become FIX cards: they may be fixed already", async () => {
    let repo = "";
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        // While the fang works, another merge fixes lib/shell.ts on main.
        writeFileSync(join(repo, "lib/shell.ts"), "\n");
        git(repo, "commit", "-qam", "fix shell on main");
        return report("done", {
          lessons: [],
          findings: [
            { title: "Unused import", path: "lib/shell.ts", detail: "unused import in lib/shell.ts" },
          ],
        });
      },
      writes: { "src/a.ts": "a\n" },
    });
    // lib/shell.ts exists when the card starts, and main fixes it while the card runs.
    repo = t.code;
    mkdirSync(join(t.code, "lib"), { recursive: true });
    writeFileSync(join(t.code, "lib/shell.ts"), "import x;\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "shell");
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual([]);
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang")?.id ?? "";
    expect(t.heart.sessions.messages(fang).some((m) => m.text.includes("lib/shell.ts changed on main"))).toBe(
      true,
    );
  });
});

describe("bugs found mid-run (report_bug)", () => {
  const bug = (path: string, title: string) => ({ title, path, detail: `${title} in ${path}` });
  /** The card a fake executor works on, from its worktree. */
  const cardOf = (cwd: string) => cwd.split("/").at(-1) ?? "";
  const FILES: Record<string, Record<string, string>> = {
    "APP-1": { "src/a/a.ts": "a\n" },
    "APP-2": { "src/b/b.ts": "b\n" },
    "FIX-0": { "lib/zero.ts": "0\n" },
    "FIX-1": { "lib/x.ts": "x\n" },
    "FIX-2": { "lib/y.ts": "y\n" },
  };
  const ask = report("needs_decision", {
    question: "Publish it?",
    options: ["yes", "no"],
    recommendation: "yes",
    irreversible: true,
  });
  const plan = (cards: unknown[]) =>
    `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
  const storedFix = (id: string, path: string) =>
    Card.parse({
      ...newCard(id, { type: "fix", writeScope: [path] }),
      priorityCritical: true,
      project: "app",
      status: "ready",
      createdAt: "2026-12-05T00:00:00Z",
    });

  function bugSetup(
    fang: (card: string, text: string) => string,
    cards: unknown[] = [newCard("APP-1", { writeScope: ["src/a/**"] })],
  ) {
    const heard = new Map<string, string[]>();
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner") return plan(cards);
        if (opts.level === "investigator") return approve;
        const card = cardOf(opts.cwd);
        heard.set(card, [...(heard.get(card) ?? []), text]);
        if (text.includes("boros-duplicates")) return "Not sure.";
        return fang(card, text);
      },
      writes: (opts) => FILES[cardOf(opts.cwd)] ?? {},
    });
    const fangOf = (card: string) =>
      t.heart.sessions.list("app").find((s) => s.kind === "fang" && s.cardId === card)?.id ?? "";
    const status = (card: string) => t.backend.cards.get(`app/${card}`)?.status;
    return { ...t, heard, fangOf, status };
  }

  it("files a deduplicated card at once, while the card that found it keeps running", async () => {
    const t = bugSetup(
      (card, text) => {
        if (card !== "APP-1") return report("done");
        if (text.startsWith("Implement"))
          return report("report_bug", {
            findings: [
              bug("lib/x.ts", "Lint config rejects tabs"),
              bug("lib/x.ts", "Lint config rejects tabs"),
            ],
          });
        return report("done");
      },
      [newCard("APP-1", { writeScope: ["src/a/**"] })],
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (t.heard.get("APP-1") ?? []).some((m) => m.includes("boros filed")));
    // Filed before the card finished, once.
    expect(t.status("APP-1")).toBe("in_progress");
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual(["app/FIX-1"]);
    expect(t.heard.get("APP-1")?.at(-1)).toContain("boros filed FIX-1");
    // A plain finding is not critical and waits for the card that found it.
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({ priorityCritical: false, dependsOn: ["APP-1"] });
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
  });

  it("makes a bug that blocks the card a critical fix based on the default branch", async () => {
    const t = bugSetup((card, text) =>
      card === "APP-1" && text.startsWith("Implement")
        ? report("report_bug", { blocks: "card", findings: [bug("lib/x.ts", "Lint config rejects tabs")] })
        : report("done"),
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.backend.cards.has("app/FIX-1"));
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({
      type: "fix",
      priorityCritical: true,
      dependsOn: [],
    });
    await t.heart.idle();
  });

  it("files a new critical fix for a blocker that repeats a backlog card, so the finder never waits on it", async () => {
    const t = bugSetup((card, text) =>
      card === "APP-1" && text.startsWith("Implement")
        ? report("report_bug", { blocks: "card", findings: [bug("lib/x.ts", "Lint config rejects tabs")] })
        : report("done"),
    );
    await createCards(t.heart, []);
    // A reminder for the same problem, never picked by the scheduler, without scope or criteria yet.
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        id: "APP-9",
        title: "Lint config rejects tabs everywhere",
        project: "app",
        repo: "web",
        type: "fix",
        risk: "low",
        status: "backlog",
        backlog: "near-term",
        version: "v1",
        createdAt: "2026-12-05T00:00:00Z",
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [],
        acceptance: [],
        references: [],
        tokenBudget: 300000,
      }),
    );
    await t.heart.command("app", "eat");
    await t.heart.idle();
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({ priorityCritical: true, dependsOn: [] });
    expect(t.status("FIX-1")).toBe("done");
    expect(t.status("APP-1")).toBe("done");
    expect(t.status("APP-9")).toBe("backlog");
    expect(
      t.backend.comments.some(
        (c) => c.card === "APP-9" && c.body.includes("the critical fix FIX-1 was filed"),
      ),
    ).toBe(true);
  });

  it("parks the card a bug blocks, gives its slot to the fix and resumes it after the fix merges", async () => {
    const t = bugSetup((card, text) => {
      if (card === "FIX-0") return text.startsWith("Implement") ? ask : report("done");
      if (card !== "APP-1") return report("done");
      if (text.startsWith("Implement")) return ask;
      if (text.includes("The user answered: go") && !text.includes("FIX-1 ended"))
        return report("report_bug", {
          blocks: "card",
          findings: [bug("lib/x.ts", "Lint config rejects tabs")],
        });
      return report("done");
    });
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision");
    // Every slot taken: a critical fix still starts, in the express slot, and holds it.
    await t.backend.createCard(t.heart.projects.get("app"), storedFix("FIX-0", "lib/zero.ts"));
    await t.heart.tick();
    await until(() => t.status("FIX-0") === "needs_decision");

    await t.heart.chat(t.fangOf("APP-1"), "go");
    await until(() => t.status("FIX-1") === "done");
    // The fix ran in the slot APP-1 yielded: the only one, while FIX-0 held the express slot.
    expect(t.status("FIX-0")).toBe("needs_decision");
    expect(
      t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("boros paused this card")),
    ).toBe(true);
    await until(() => t.status("APP-1") === "done");
    expect(t.backend.prs.map((p) => p.card)).toEqual(["FIX-1", "APP-1"]);
    expect(t.heard.get("APP-1")?.some((m) => m.includes("FIX-1 ended"))).toBe(true);
    // Its work was kept on its branch while it waited.
    const log = git(t.code, "log", "--format=%s", "feat/APP-1-card-app-1");
    expect(log).toContain("wip(APP-1): kept while waiting for FIX-1");
    await t.heart.chat(t.fangOf("FIX-0"), "go");
    await t.heart.idle();
  });

  it("starts a critical fix in the express slot when every slot is taken, and only one", async () => {
    const t = bugSetup((_card, text) => (text.startsWith("Implement") ? ask : report("done")));
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision");
    const project = t.heart.projects.get("app");
    await t.backend.createCard(project, storedFix("FIX-0", "lib/zero.ts"));
    await t.backend.createCard(project, storedFix("FIX-1", "lib/x.ts"));
    await t.heart.tick();
    expect(t.heart.runningCards().sort()).toEqual(["app/APP-1", "app/FIX-0"]);
    expect(t.status("FIX-1")).toBe("ready");
    for (const card of ["APP-1", "FIX-0"]) {
      await until(() => t.fangOf(card) !== "" && t.status(card) === "needs_decision");
      await t.heart.chat(t.fangOf(card), "go");
    }
    await until(() => t.status("FIX-1") === "needs_decision");
    await t.heart.chat(t.fangOf("FIX-1"), "go");
    await t.heart.idle();
  });

  it("pauses a low-priority fang at a turn boundary for a bug that blocks everything, and resumes it", async () => {
    const t = bugSetup(
      (card, text) => {
        if (card === "APP-1" && text.includes("The user answered: go") && !text.includes("ended"))
          return report("report_bug", {
            blocks: "everything",
            findings: [
              bug("lib/x.ts", "Lint config rejects tabs"),
              bug("lib/y.ts", "Database migration drops column"),
            ],
          });
        // FIX-1 holds its slot until answered, so FIX-2 can only run in a slot another card yields.
        if (card === "FIX-2") return report("done");
        return text.startsWith("Implement") ? ask : report("done");
      },
      [
        newCard("APP-1", { writeScope: ["src/a/**"] }),
        // Later version: the scheduler would pick it last, so it is the one to pause.
        newCard("APP-2", { writeScope: ["src/b/**"], version: "v2" }),
      ],
    );
    t.settings.update({ scheduler: { maxAgents: 2 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision" && t.status("APP-2") === "needs_decision");
    await t.backend.createCard(t.heart.projects.get("app"), storedFix("FIX-0", "lib/zero.ts"));
    await t.heart.tick();
    await until(() => t.status("FIX-0") === "needs_decision");

    await t.heart.chat(t.fangOf("APP-1"), "go");
    await until(() => t.heart.runner.pauseRequested("app", "APP-2"));
    // FIX-1 took the slot APP-1 yielded; FIX-2 has none, and the express slot is FIX-0's.
    expect(t.heart.runningCards()).toContain("app/FIX-1");
    expect(t.heart.runningCards()).not.toContain("app/FIX-2");
    // The pause takes effect at APP-2's next turn boundary: after the user's answer, before it is sent.
    await t.heart.chat(t.fangOf("APP-2"), "go");
    await until(() => t.status("FIX-2") === "done");
    expect(t.heart.runner.parkedCards().map((p) => p.card)).toContain("APP-2");
    await until(() => t.status("APP-2") === "done");
    const resumed = t.heard.get("APP-2")?.at(-1) ?? "";
    expect(resumed).toContain("FIX-2 ended");
    expect(resumed).toContain("The user answered: go");
    expect(git(t.code, "log", "--format=%s", "feat/APP-2-card-app-2")).toContain(
      "wip(APP-2): kept while waiting for FIX-2",
    );
    // APP-1 waits for both fixes.
    expect(t.status("APP-1")).toBe("in_progress");
    await until(() => t.status("FIX-1") === "needs_decision");
    await t.heart.chat(t.fangOf("FIX-1"), "go");
    await until(() => t.status("APP-1") === "done");
    await t.heart.chat(t.fangOf("FIX-0"), "go");
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
  });

  it("wakes a parked finder when the fix it waits for ends blocked, and tells its fang", async () => {
    const t = bugSetup((card, text) => {
      if (card === "FIX-1") return report("blocked", { summary: "The lint config is owned elsewhere." });
      if (card !== "APP-1") return report("done");
      if (text.startsWith("Implement"))
        return report("report_bug", {
          blocks: "card",
          findings: [bug("lib/x.ts", "Lint config rejects tabs")],
        });
      return report("done");
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "done");
    expect(t.status("FIX-1")).toBe("blocked");
    expect(t.heart.runner.parkedCards()).toEqual([]);
    expect(t.heard.get("APP-1")?.at(-1)).toContain("FIX-1 ended blocked");
    await t.heart.idle();
  });

  it("starts no urgent fix, and pauses nobody for it, that the economy does not allow now", async () => {
    const t = bugSetup(
      (card, text) => {
        if (card === "APP-1" && text.includes("The user answered: go") && !text.includes("ended"))
          return report("report_bug", {
            blocks: "everything",
            findings: [bug("lib/x.ts", "Lint config rejects tabs")],
          });
        if (card === "FIX-1") return report("done");
        return text.startsWith("Implement") ? ask : report("done");
      },
      [
        newCard("APP-1", { writeScope: ["src/a/**"] }),
        newCard("APP-2", { writeScope: ["src/b/**"], version: "v2" }),
      ],
    );
    t.settings.update({ scheduler: { maxAgents: 2 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.status("APP-1") === "needs_decision" && t.status("APP-2") === "needs_decision");
    await t.backend.createCard(t.heart.projects.get("app"), storedFix("FIX-0", "lib/zero.ts"));
    await t.heart.tick();
    await until(() => t.status("FIX-0") === "needs_decision");
    // As under Always Feasting with a risk it does not take: the fix may not start.
    const eligible = t.heart.economy.eligible.bind(t.heart.economy);
    t.heart.economy.eligible = (project) => (c) => c.id !== "FIX-1" && eligible(project)(c);

    await t.heart.chat(t.fangOf("APP-1"), "go");
    await until(() => t.heart.runner.parkedCards().some((p) => p.card === "APP-1"));
    await t.heart.tick();
    // Neither the slot APP-1 freed nor a pause of APP-2 goes to it.
    expect(t.heart.runningCards()).not.toContain("app/FIX-1");
    expect(t.heart.runner.pauseRequested("app", "APP-2")).toBe(false);

    t.heart.economy.eligible = eligible;
    await t.heart.tick();
    await until(() => t.status("APP-1") === "done");
    expect(t.status("FIX-1")).toBe("done");
    await t.heart.chat(t.fangOf("APP-2"), "go");
    await t.heart.chat(t.fangOf("FIX-0"), "go");
    await t.heart.idle();
  });
});

describe("a card with a model override (UI-50)", () => {
  async function pinnedCard() {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        status: "ready",
        createdAt: "2026-12-01T00:00:00Z",
        tokenBudget: 777_000,
        modelOverride: { runtime: "fake", model: "pinned-model", effort: "max" },
      }),
    );
    return t;
  }
  const fangModels = (t: Awaited<ReturnType<typeof pinnedCard>>) =>
    t.fake.sessions.filter((s) => s.level === "executor").map((s) => ({ model: s.model, effort: s.effort }));

  it("starts the fang on the override's model and effort when the card is bitten", async () => {
    const t = await pinnedCard();
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(fangModels(t)[0]).toEqual({ model: "pinned-model", effort: "max" });
    expect(t.fake.sessions.filter((s) => s.level === "investigator").map((s) => s.model)).not.toContain(
      "pinned-model",
    );
    expect(t.backend.cards.get("app/APP-1")?.tokenBudget).toBe(777_000);
  });

  it("starts the fang on the override's model and effort when the project eats", async () => {
    const t = await pinnedCard();
    await t.heart.command("app", "eat");
    await t.heart.idle();
    expect(fangModels(t)[0]).toEqual({ model: "pinned-model", effort: "max" });
  });
});
