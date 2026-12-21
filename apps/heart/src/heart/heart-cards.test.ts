import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoardCard, Card, CardHistory } from "@boros/shared";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  approve,
  chatSays,
  createCards,
  git,
  newCard,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { Git } from "../git";
import { cardToIssue } from "../github/cards";
import { createApp } from "../server/app";
import { HeadAction } from "../sessions/protocol";

afterEach(stopHeart);

describe("the lessons pull request", () => {
  const LESSONS = ".claude/rules/lessons.md";
  /** The always-loaded lesson file: the defaults' area rules for project `app` place no test lesson in an area. */
  const GENERAL = ".claude/rules/lessons/general.md";
  const BRANCH = "docs/LESSONS-1-lessons";
  const many = (n: number) => Array.from({ length: n }, (_, i) => `lesson ${i}`);
  const changes = '```boros-verdict\n{"verdict":"changes","findings":["a line holds a secret"]}\n```';

  /** One card, APP-1, ran and merged, reporting these lessons; the lessons card's review answers `verdict`. */
  async function learned(lessons: string[], { verdict = approve } = {}) {
    let now = new Date("2026-12-08T12:00:00Z");
    const env = setup(
      {
        respond: (opts) => {
          if (opts.level === "planner") return "ok";
          if (opts.level === "investigator")
            return opts.instructions.includes("# LESSONS-") ? verdict : approve;
          mkdirSync(join(opts.cwd, "src"), { recursive: true });
          writeFileSync(join(opts.cwd, "src/a.ts"), "a\n");
          return report("done", { lessons });
        },
      },
      undefined,
      { now: () => now },
    );
    const card = Card.parse({
      ...newCard("APP-1"),
      project: "app",
      status: "ready",
      createdAt: now.toISOString(),
    });
    await env.backend.createCard(env.heart.projects.get("app"), card);
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    // A lessons card starts only where the economy allows a card: `eat` makes the project eat and ticks.
    const eat = async () => {
      await env.heart.command("app", "eat");
      await env.heart.idle();
    };
    const later = (hours: number) => {
      now = new Date(now.getTime() + hours * 3_600_000);
    };
    const status = () => env.backend.cards.get("app/LESSONS-1")?.status;
    const lessonCards = () => [...env.backend.cards.values()].filter((c) => c.id.startsWith("LESSONS-"));
    return { ...env, eat, later, status, lessonCards };
  }

  it("is not made while the project is not eating", async () => {
    const t = await learned(many(10));
    await t.heart.tick();
    await t.heart.idle();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("is not made while the user has paused the project", async () => {
    const t = await learned(many(10));
    await t.heart.command("app", "bask");
    await t.heart.tick();
    await t.heart.idle();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("is made as soon as 10 lessons wait, reviewed and merged", async () => {
    const t = await learned(many(10));
    await t.eat();
    expect(t.status()).toBe("done");
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "LESSONS-1", branch: BRANCH, merged: true });
    expect(git(t.code, "diff", "--name-only", `main...${BRANCH}`).trim()).toBe(GENERAL);
    const file = git(t.code, "show", `${BRANCH}:${GENERAL}`);
    expect(file).toContain("- lesson 0 (APP-1)");
    expect(file).toContain("- lesson 9 (APP-1)");
    expect(t.fake.sessions.some((o) => o.instructions.includes("# LESSONS-1"))).toBe(true);
    // Merged lessons are not proposed again.
    t.later(48);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(1);
  });

  it("waits a day when fewer than 10 lessons wait", async () => {
    const t = await learned(["remember Y"]);
    t.later(23);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(0);
    t.later(1);
    await t.eat();
    expect(t.status()).toBe("done");
    expect(git(t.code, "show", `${BRANCH}:${GENERAL}`)).toContain("- remember Y (APP-1)");
  });

  it("is not made for lessons the legacy file already holds", async () => {
    const t = await learned(["remember Y"]);
    mkdirSync(join(t.code, ".claude/rules"), { recursive: true });
    writeFileSync(join(t.code, LESSONS), "# Lessons learned\n\n- Remember Y. (APP-9)\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "lessons");
    t.later(24);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("is not made for lessons an area file already holds", async () => {
    const t = await learned(["remember Y"]);
    mkdirSync(join(t.code, ".claude/rules/lessons"), { recursive: true });
    writeFileSync(join(t.code, GENERAL), "# Lessons learned\n\n- Remember Y. (APP-9)\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "lessons");
    t.later(24);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(0);
  });

  it("writes a lesson into the file of the area the settings' rules give it", async () => {
    const t = await learned(["Seed the fixture before each run"]);
    t.later(24);
    await t.eat();
    expect(t.status()).toBe("done");
    const tests = ".claude/rules/lessons/tests.md";
    expect(git(t.code, "diff", "--name-only", `main...${BRANCH}`).trim()).toBe(tests);
    expect(git(t.code, "show", `${BRANCH}:${tests}`)).toContain("- Seed the fixture before each run (APP-1)");
  });

  it("is closed when the review refuses it, and tried again a day later", async () => {
    const t = await learned(many(10), { verdict: changes });
    await t.eat();
    expect(t.status()).toBe("cancelled");
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "LESSONS-1", closed: true, merged: false });
    expect(t.backend.comments.some((c) => c.body.includes("a line holds a secret"))).toBe(true);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(1);
    t.later(24);
    await t.eat();
    expect(t.lessonCards()).toHaveLength(2);
  });

  it("merges without a tap even when the project protects the lessons path", async () => {
    const t = await learned(["remember Y"]);
    t.settings.update({
      quality: { approvalRisks: ["low", "high"] },
      scope: { projects: { app: [".claude/**"] } },
    });
    t.later(24);
    await t.eat();
    expect(t.lessonCards()[0]?.risk).toBe("high");
    expect(t.heart.runner.pendingApprovals()).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prs.at(-1)?.merged).toBe(true);
    expect(t.heart.runner.approve("app", "LESSONS-1")).toBe(false);
  });

  it("shows merging without a wait and refuses approval during and after a failed merge", async () => {
    const t = await learned(["remember Y"]);
    t.settings.update({ quality: { approvalRisks: ["low", "high"] } });
    t.later(24);
    const during: unknown[] = [];
    t.backend.merge = async () => {
      during.push(t.status(), t.heart.runner.approve("app", "LESSONS-1"));
      throw new Error("merge refused");
    };
    await t.eat();
    expect(during).toEqual(["merging", false]);
    expect(t.status()).toBe("cancelled");
    expect(t.heart.runner.approve("app", "LESSONS-1")).toBe(false);
  });

  it("is cancelled by a restart that found it unfinished, keeping its lessons", async () => {
    const t = await learned(["remember Y"]);
    t.later(24);
    let checking = false;
    let release = () => {};
    const checks = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.backend.checks = async () => {
      checking = true;
      await checks;
      return "success";
    };
    await t.heart.command("app", "eat");
    await until(() => checking);
    await t.heart.recover();
    release();
    await t.heart.idle();
    expect(t.status()).toBe("cancelled");
    expect(t.backend.prs.at(-1)).toMatchObject({ card: "LESSONS-1", closed: true, merged: false });
    expect(t.db.all("SELECT key FROM lessons")).toHaveLength(1);
  });
});

describe("rescue sessions (ADR 0014)", () => {
  function rescueSetup(chewSays: string[] = [approve]) {
    const told: string[] = [];
    let reviews = 0;
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator")
          return chewSays[Math.min(reviews++, chewSays.length - 1)] ?? approve;
        if (opts.level === "executor") told.push(text);
        return "Found it: the sandbox blocked pnpm. Fixed and checked.";
      },
      writes: { "src/fix.ts": "export const fixed = true;\n" },
    });
    const idleAgent = () =>
      until(() => {
        const r = env.heart.rescue.get("app");
        return !!r && env.heart.sessions.get(r.sessionId)?.state === "waiting_user";
      });
    return { ...env, told, idleAgent, reviews: () => reviews };
  }

  it("talks to the user, ships through review and CI, and records a high-risk card", async () => {
    const t = rescueSetup();
    const r = await t.heart.startRescue("app", "pnpm fails in every card");
    expect(r.card).toMatchObject({ id: "RESCUE-1", risk: "high", type: "fix" });
    await t.idleAgent();
    expect(t.told[0]).toBe("pnpm fails in every card");
    const opts = t.fake.sessions.find((o) => o.cwd === r.worktree);
    expect(opts).toMatchObject({ level: "executor", allowWebSearch: true });
    // The whole repository is leased: no card of it starts meanwhile.
    expect(t.heart.leases()).toEqual([{ project: "app", card: "RESCUE-1", scopes: ["web:**"] }]);

    await t.heart.chat(r.sessionId, "also add a test");
    expect(t.told[1]).toBe("also add a test");

    expect(await t.heart.shipRescue("app")).toBe("merged");
    expect(t.backend.prs).toEqual([expect.objectContaining({ branch: "fix/RESCUE-1-rescue", merged: true })]);
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("done");
    expect(t.heart.rescue.get("app")).toBeNull();
    expect(t.heart.leases()).toEqual([]);
    expect(t.heart.sessions.get(r.sessionId)?.state).toBe("ended");
  });

  it("sends review findings back to the agent and ships again", async () => {
    const t = rescueSetup([
      '```boros-verdict\n{"verdict":"changes","findings":["add a test"]}\n```',
      approve,
    ]);
    const r = await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.shipRescue("app")).toBe("changes_requested");
    await t.idleAgent();
    expect(t.told.at(-1)).toContain("1. add a test");
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("in_progress");
    expect(await t.heart.shipRescue("app")).toBe("merged");
    expect(t.backend.prs).toHaveLength(1);
    expect(t.heart.sessions.get(r.sessionId)?.state).toBe("ended");
  });

  it("sends review findings written as objects back to the agent", async () => {
    const t = rescueSetup([
      '```boros-verdict\n{"verdict":"changes","findings":[{"id":1,"file":"src/fix.ts","line":3,"rule":"AGENTS.md","summary":"cancelled cards vanish"}]}\n```',
    ]);
    await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.shipRescue("app")).toBe("changes_requested");
    await t.idleAgent();
    expect(t.told.at(-1)).toContain("1. src/fix.ts:3: cancelled cards vanish (AGENTS.md)");
  });

  it("sends the review's own text to the agent when its verdict cannot be read", async () => {
    const unreadable =
      'Cancelled cards vanish from the board.\n```boros-verdict\n{"verdict":"maybe","findings":[]}\n```';
    // The heart asks once more for the verdict, which is still unreadable.
    const t = rescueSetup([unreadable, unreadable, approve]);
    await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.shipRescue("app")).toBe("changes_requested");
    await t.idleAgent();
    expect(t.told.at(-1)).toContain("Cancelled cards vanish from the board.");
  });

  it("logs a rescue that fails to start", async () => {
    const t = rescueSetup();
    t.backend.createCard = async () => {
      throw new Error("GitHub is down");
    };
    await expect(t.heart.startRescue("app", "fix it")).rejects.toThrow("GitHub is down");
    expect(t.logged).toContainEqual(expect.stringMatching(/^warn .*rescue.*app.*GitHub is down/));
  });

  it("refuses to ship while the agent works, or with nothing changed", async () => {
    const t = setup({ respond: () => "nothing to do" });
    await t.heart.startRescue("app", "look around");
    await until(
      () => t.heart.sessions.get(t.heart.rescue.get("app")?.sessionId ?? "")?.state === "waiting_user",
    );
    await expect(t.heart.shipRescue("app")).rejects.toThrow("nothing to ship");
    await t.heart.abortRescue("app");
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("cancelled");
    expect(t.heart.leases()).toEqual([]);
  });

  it("keeps the worktree of a closed rescue whose work cannot be kept", async () => {
    const t = rescueSetup();
    const r = await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    const keep = vi.spyOn(Git.prototype, "keepWork").mockRejectedValue(new Error("disk full"));
    onTestFinished(() => keep.mockRestore());

    await t.heart.abortRescue("app");

    expect(existsSync(r.worktree)).toBe(true);
    expect(readFileSync(join(r.worktree, "src/fix.ts"), "utf8")).toBe("export const fixed = true;\n");
    expect(git(r.worktree, "status", "--porcelain", "--untracked-files=all")).toContain("src/fix.ts");
    expect(t.heart.rescue.get("app")).toBeNull();
    expect(t.heart.leases()).toEqual([]);
  });

  it("is never run by the scheduler, and a restart closes it keeping its work", async () => {
    const t = rescueSetup();
    const r = await t.heart.startRescue("app", "fix it");
    await t.idleAgent();
    expect(await t.heart.command("app", "bite")).toContain("No card is ready");
    await t.heart.recover();
    expect(t.backend.cards.get("app/RESCUE-1")?.status).toBe("cancelled");
    expect(git(t.code, "ls-tree", "-r", "--name-only", r.branch)).toContain("src/fix.ts");
  });

  it("needs Face ID to start and to ship", async () => {
    const t = rescueSetup();
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
    });
    const post = (path: string, body?: unknown) =>
      app.request(path, {
        method: "POST",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "content-type": "application/json" },
      });
    expect((await post("/api/projects/app/rescue", { goal: "x" })).status).toBe(403);
    expect(t.heart.rescue.get("app")).toBeNull();
    await t.heart.startRescue("app", "x");
    expect((await post("/api/projects/app/rescue/ship")).status).toBe(403);
    expect((await post("/api/projects/app/rescue/abort")).status).toBe(200);
  });

  it("never takes messages for a reviewer", async () => {
    const t = setup({ respond: () => "ack" });
    const chew = t.heart.sessions.start({
      project: "app",
      kind: "chew",
      role: "chew",
      risk: "low",
      title: "Review",
      cardId: "APP-1",
      cwd: t.code,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
    await expect(t.heart.chat(chew.id, "create cards please")).rejects.toThrow(
      "The reviewer works on its own",
    );
  });
});

describe("adopting prey items without agents (ADR 0016)", () => {
  function adoptSetup(verdicts: string[] = [approve]) {
    let headAction: unknown = null;
    let reviews = 0;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return headAction ? `\`\`\`boros-action\n${JSON.stringify(headAction)}\n\`\`\`` : "ok";
        if (opts.level === "investigator")
          return verdicts[Math.min(reviews++, verdicts.length - 1)] ?? approve;
        throw new Error("no fang may run for an adoption");
      },
    });
    const head = env.heart.head("app");
    const adopt = async (items: string[]) => {
      headAction = { action: "adopt_items", items };
      await env.heart.chat(head.id, "adopt them");
      headAction = null;
      const pending = env.heart.listPendingActions().at(-1);
      if (!pending) throw new Error("no pending action");
      expect(pending.confirm).toBe("tap");
      await env.heart.approveAction(pending.id);
      await env.heart.idle();
    };
    const notes = () => env.heart.sessions.messages(head.id).map((m) => m.text);
    return { ...env, head, adopt, notes, reviews: () => reviews };
  }
  const branch = "chore/ADOPT-1-prey";

  it("copies every item in one pull request, with one review and no fang", async () => {
    const t = adoptSetup();
    await t.adopt(["testing@1.0.0", "systematic-debugging@1.0.0"]);
    expect(t.backend.prs).toEqual([expect.objectContaining({ branch, merged: true })]);
    const files = git(t.code, "ls-tree", "-r", "--name-only", branch).split("\n");
    expect(files).toContain(".claude/rules/testing.md");
    expect(files).toContain(".claude/skills/systematic-debugging/SKILL.md");
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "executor")).toHaveLength(0);
    expect(t.reviews()).toBe(1);
    expect(t.heart.leases()).toEqual([]);
    expect(
      t.notes().some((n) => n.includes("ADOPT-1: testing@1.0.0, systematic-debugging@1.0.0 — merged")),
    ).toBe(true);
  });

  it("leaves out an item whose file the project changed", async () => {
    const t = adoptSetup();
    mkdirSync(join(t.code, ".claude/rules"), { recursive: true });
    writeFileSync(join(t.code, ".claude/rules/testing.md"), "# our own testing rules\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "our rules");
    await t.adopt(["testing@1.0.0", "conventional-commits@1.0.0"]);
    expect(git(t.code, "show", `${branch}:.claude/rules/testing.md`)).toBe("# our own testing rules\n");
    expect(git(t.code, "ls-tree", "-r", "--name-only", branch)).toContain(
      ".claude/rules/conventional-commits.md",
    );
    expect(
      t
        .notes()
        .some((n) => n.includes("Left out: testing@1.0.0: the project changed .claude/rules/testing.md")),
    ).toBe(true);
  });

  it("creates nothing for an unknown item or an old version", async () => {
    const t = adoptSetup();
    await expect(t.adopt(["nope@1.0.0"])).rejects.toThrow('the prey has no item "nope"');
    await expect(t.adopt(["testing@0.9.0"])).rejects.toThrow("testing is at 1.0.0 in the prey");
    expect([...t.backend.cards.keys()].some((k) => k.includes("ADOPT"))).toBe(false);
  });

  it("does not merge when CI keeps being cancelled", async () => {
    const t = adoptSetup();
    t.backend.checkStates = ["cancelled", "cancelled", "cancelled"];
    await t.adopt(["testing@1.0.0"]);
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("blocked");
  });

  it("does not merge when the review asks for changes", async () => {
    const t = adoptSetup([
      '```boros-verdict\n{"verdict":"changes","findings":["contradicts AGENTS.md"]}\n```',
    ]);
    await t.adopt(["testing@1.0.0"]);
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(t.backend.cards.get("app/ADOPT-1")?.status).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain("contradicts AGENTS.md");
  });
});

describe("card ids", () => {
  it("are never reused, not even those of cancelled cards", async () => {
    const plan = (id: string) =>
      `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard(id)] })}\n\`\`\``;
    const next = "APP-1";
    const t = setup({ respond: (opts) => (opts.level === "planner" ? plan(next) : "ok") });
    const said: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") said.push(m.message.text);
    });
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "plan");
    const first = t.backend.cards.get("app/APP-1") as Card;
    await t.backend.setStatus(t.heart.projects.get("app"), first, "cancelled");

    await t.heart.chat(head.id, "plan again");
    expect(said.some((m) => m.startsWith("Created 1 card(s): APP-2 (you sent APP-1, #2)"))).toBe(true);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("ready");
  });

  const block = (action: unknown) => `\`\`\`boros-action\n${JSON.stringify(action)}\n\`\`\``;

  /** A head that answers its first message with `answer`. */
  async function headSays(answer: string, before?: (t: ReturnType<typeof setup>) => void) {
    const heard: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level !== "planner") return "ok";
        heard.push(text);
        return heard.length === 1 ? answer : "ok";
      },
    });
    before?.(t);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "plan");
    const nextTurn = async () => {
      await t.heart.chat(head.id, "and then?");
      return heard.at(-1) ?? "";
    };
    return { ...t, head, nextTurn };
  }

  const existing = (id: string) =>
    Card.parse({ ...newCard(id), project: "app", status: "ready", createdAt: "2026-01-01T00:00:00Z" });

  it("resolves placeholders between the cards of one action and tells the head the final ids", async () => {
    const t = await headSays(
      block({
        action: "create_cards",
        cards: [
          newCard("APP-?1"),
          newCard("APP-?2", { dependsOn: ["APP-?1"], acceptance: ["Works once APP-?1 is merged"] }),
        ],
      }),
      (env) => env.backend.cards.set("app/APP-4", existing("APP-4")),
    );
    const second = t.backend.cards.get("app/APP-6");
    expect(second?.dependsOn).toEqual(["APP-5"]);
    expect(second?.acceptance).toEqual(["Works once APP-5 is merged"]);
    expect(await t.nextTurn()).toMatch(
      /Created 2 card\(s\): APP-5 \(you sent APP-\?1.*APP-6 \(you sent APP-\?2/,
    );
  });

  it("resolves a placeholder in a later action of the same message", async () => {
    const t = await headSays(
      [
        block({ action: "create_cards", cards: [newCard("APP-?1")] }),
        block({
          action: "update_card",
          card: "APP-4",
          reason: "needs it",
          changes: { dependsOn: ["APP-?1"] },
        }),
      ].join("\n"),
      (env) => env.backend.cards.set("app/APP-4", existing("APP-4")),
    );
    expect(t.backend.cards.get("app/APP-4")?.dependsOn).toEqual(["APP-5"]);
    expect(chatSays(t.heart, t.head.id, "Not cards of this project")).toBe(false);
  });

  it("refuses a placeholder that no card of the message has, and keeps no id for the refused batch", async () => {
    const t = await headSays(
      block({ action: "create_cards", cards: [newCard("APP-?1", { dependsOn: ["APP-?9"] })] }),
    );
    expect(chatSays(t.heart, t.head.id, "APP-1 depends on APP-?9 (no such card)")).toBe(true);
    expect(t.backend.cards.size).toBe(0);
  });

  /** Cards become their issues, `web#<number>`, as on GitHub (boros#850). */
  const issueIds = (env: ReturnType<typeof setup>) => {
    env.backend.issueIds = true;
  };

  it("creates each card of create_cards as its issue, web#<number>, never under the id the heart reserved", async () => {
    const t = await headSays(block({ action: "create_cards", cards: [newCard("APP-?1")] }), issueIds);
    expect([...t.backend.cards.values()].map((c) => [c.id, c.title, c.alias])).toEqual([
      ["web#1", "Card web#1", undefined],
    ]);
    expect(t.heart.cachedCard("app", "web#1")?.issueIdentity).toBeUndefined();
  });

  it("gives a card created by create_cards an issue title without an id prefix", async () => {
    const titles: string[] = [];
    await headSays(block({ action: "create_cards", cards: [newCard("APP-?1")] }), (env) => {
      const create = env.backend.createCard.bind(env.backend);
      env.backend.createCard = async (...args: Parameters<typeof create>) => {
        titles.push(cardToIssue(args[1]).title);
        return create(...args);
      };
    });
    expect(titles).toHaveLength(1);
    expect(titles[0]).not.toMatch(/^[A-Z][A-Z0-9]*-\d+ /);
  });

  it("resolves placeholders to the issue references, in dependsOn too, and gives the head those references", async () => {
    const t = await headSays(
      block({
        action: "create_cards",
        cards: [
          // The first card names one created after it: it is pointed at that card's issue once it exists.
          newCard("APP-?1", { dependsOn: ["APP-?2"], acceptance: ["Works with APP-?2"] }),
          newCard("APP-?2"),
          newCard("APP-?3", { dependsOn: ["APP-?1"], acceptance: ["Works once APP-?1 is merged"] }),
        ],
      }),
      issueIds,
    );
    const card = (id: string) => t.backend.cards.get(`app/${id}`);
    expect(card("web#1")).toMatchObject({ dependsOn: ["web#2"], acceptance: ["Works with web#2"] });
    expect(card("web#3")).toMatchObject({
      dependsOn: ["web#1"],
      acceptance: ["Works once web#1 is merged"],
    });
    expect(t.heart.cachedCard("app", "web#1")?.dependsOn).toEqual(["web#2"]);
    // The head reads them as `#n` in its single-repo project (boros#848).
    expect(await t.nextTurn()).toMatch(
      /Created 3 card\(s\): #1 \(you sent APP-\?1\), #2 \(you sent APP-\?2\), #3 \(you sent APP-\?3\)/,
    );
  });

  it("never gives one identity to two cards: two concurrent batches with the same placeholder create two cards", async () => {
    const t = setup({ respond: () => "ok" });
    issueIds(t);
    const head = t.heart.head("app");
    const create = (title: string) =>
      t.heart.toolAction(
        "app",
        head.id,
        HeadAction.parse({
          action: "create_cards",
          cards: [{ ...newCard("APP-?1"), title, writeScope: [`src/${title}/**`] }],
        }),
      );
    const [one, two] = await Promise.all([create("one"), create("two")]);
    const made = [...t.backend.cards.values()];
    expect(made.map((c) => c.id).sort()).toEqual(["web#1", "web#2"]);
    expect(made.map((c) => c.title).sort()).toEqual(["one", "two"]);
    expect([one, two].map((r) => /APP-\?1 → (web#\d+)/.exec(r)?.[1]).sort()).toEqual(["web#1", "web#2"]);
  });
});

describe("review findings need evidence (ADR 0048)", () => {
  const verdict = (findings: unknown[]) =>
    `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings })}\n\`\`\``;
  const verification = (answers: Array<[number, boolean]>) =>
    `\`\`\`boros-verification\n${JSON.stringify({ findings: answers.map(([finding, confirmed]) => ({ finding, confirmed, why: confirmed ? "seen" : "not in the code" })) })}\n\`\`\``;
  const evidenced = (summary: string) => ({
    severity: "blocking",
    file: "src/a.ts",
    line: 1,
    summary,
    evidence: "1: a",
  });

  /**
   * APP-1 (and APP-2, open) planned; APP-1's first review answers `first`, later ones approve. The verifier answers
   * `verifier` (default: a text it cannot read); the fang answers duplicate checks with `duplicates`.
   */
  function reviewSetup(
    first: string,
    {
      verifier = "I looked.",
      duplicates = "No answer.",
      risk = "low" as Card["risk"],
      title = undefined as string | undefined,
    } = {},
  ) {
    let reviews = 0;
    const fixes: string[] = [];
    const verifiers: string[] = [];
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({
            action: "create_cards",
            cards: [
              newCard("APP-1", { risk, ...(title === undefined ? {} : { title }) }),
              newCard("APP-2", { title: "Rework the shell", writeScope: ["lib/other/**"] }),
            ],
          })}\n\`\`\``;
        if (opts.level === "investigator") {
          if (opts.instructions.includes("You are the boros review verifier")) {
            verifiers.push(opts.instructions);
            return verifier;
          }
          return reviews++ === 0 ? first : approve;
        }
        if (text.includes("boros-duplicates")) return duplicates;
        if (text.includes("The review requested changes")) fixes.push(text);
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const run = async () => {
      await createCards(t.heart, []);
      await t.heart.command("app", "bite", "APP-1");
      await t.heart.idle();
    };
    const status = () => t.backend.cards.get("app/APP-1")?.status;
    return { ...t, run, fixes, verifiers, status, reviews: () => reviews };
  }

  it("merges without a new round when blocking findings cite neither evidence nor a rule", async () => {
    const t = reviewSetup(verdict([{ severity: "blocking", file: "src/a.ts", summary: "feels wrong" }]));
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.verifiers).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.backend.prComments).toEqual([
      expect.objectContaining({
        card: "APP-1",
        pr: 1,
        body: expect.stringContaining("src/a.ts: feels wrong"),
      }),
    ]);
  });

  it("waits for the user's approval instead of a new round on an irreversible card", async () => {
    const t = reviewSetup(verdict([{ severity: "blocking", summary: "feels wrong" }]), {
      risk: "high",
      title: "Publish the package to npm",
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.status() === "awaiting_approval");
    expect(t.status()).toBe("awaiting_approval");
    expect(t.fixes).toEqual([]);
  });

  it("sends the fang exactly the findings the verifier confirms, then reviews again", async () => {
    const t = reviewSetup(verdict([evidenced("drops cancelled cards"), evidenced("loses the order")]), {
      verifier: verification([
        [1, true],
        [2, false],
      ]),
    });
    await t.run();
    expect(t.verifiers[0]).toContain("1. src/a.ts:1: drops cancelled cards\n   Evidence: 1: a");
    expect(t.fixes).toHaveLength(1);
    expect(t.fixes[0]).toContain("1. src/a.ts:1: drops cancelled cards");
    expect(t.fixes[0]).not.toContain("loses the order");
    expect(t.reviews()).toBe(2);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments[0]?.body).toContain("src/a.ts:1: loses the order — not in the code");
  });

  it("does not send a finding the verifier does not confirm", async () => {
    const t = reviewSetup(verdict([evidenced("drops cancelled cards")]), {
      verifier: verification([[1, false]]),
    });
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
  });

  it("sends the evidenced findings when the verifier's answer cannot be read", async () => {
    const t = reviewSetup(
      verdict([
        evidenced("drops cancelled cards"),
        { severity: "blocking", summary: "a hunch", rule: "AGENTS.md" },
      ]),
    );
    await t.run();
    expect(t.verifiers).toHaveLength(1);
    expect(t.fixes[0]).toContain("1. src/a.ts:1: drops cancelled cards");
    expect(t.fixes[0]).toContain("2. a hunch (AGENTS.md)");
    expect(t.status()).toBe("done");
  });

  it("posts nits as one pull request comment and never starts a round", async () => {
    const t = reviewSetup(
      verdict([
        { severity: "nit", file: "src/a.ts", line: 1, summary: "rename a" },
        { severity: "nit", summary: "shorter comment" },
      ]),
    );
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments).toHaveLength(1);
    expect(t.backend.prComments[0]?.body).toContain("- src/a.ts:1: rename a\n- shorter comment");
  });

  it("reads legacy string findings as nits", async () => {
    const t = reviewSetup(verdict(["add a test"]));
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.prComments[0]?.body).toContain("- add a test");
  });

  it("files pre-existing findings as follow-up cards and never starts a round", async () => {
    const t = reviewSetup(
      verdict([
        {
          severity: "pre_existing",
          file: "lib/shell.ts",
          summary: "the shell leaks a handle",
          evidence: "3: open()",
        },
      ]),
    );
    await t.run();
    expect(t.fixes).toEqual([]);
    expect(t.status()).toBe("done");
    expect(t.backend.cards.get("app/FIX-1")).toMatchObject({
      title: "the shell leaks a handle",
      writeScope: ["lib/shell.ts"],
    });
  });

  it("deduplicates pre-existing findings against the open cards", async () => {
    const t = reviewSetup(
      verdict([{ severity: "pre_existing", file: "lib/shell.ts", summary: "the shell leaks a handle" }]),
      {
        duplicates: '```boros-duplicates\n{"findings": [{"finding": 1, "duplicateOf": "APP-2"}]}\n```',
      },
    );
    await t.run();
    expect([...t.backend.cards.keys()].filter((k) => k.includes("FIX"))).toEqual([]);
    expect(t.backend.comments.some((c) => c.card === "APP-2" && c.body.includes("lib/shell.ts"))).toBe(true);
  });
});

describe("cancelling a card", () => {
  it("closes its open pull request and keeps the branch", async () => {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1", { title: "Publish the package to npm", risk: "high" })] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    // Irreversible (publishing outside): the pull request is open and waits for the user's approval.
    await until(() => t.backend.cards.get("app/APP-1")?.status === "awaiting_approval");
    expect(t.backend.prs).toEqual([expect.objectContaining({ merged: false })]);

    expect(t.heart.runner.cancel("app", "APP-1", "not needed anymore")).toBe(true);
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("cancelled");
    expect(t.backend.prs[0]).toMatchObject({ merged: false, closed: true });
    expect(
      t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("Closed its pull request(s): #1")),
    ).toBe(true);
    expect(git(t.code, "branch", "--list", t.backend.prs[0]?.branch ?? "")).toContain("APP-1");
  });
});

describe("card branches", () => {
  it("are told apart by the exact card id", async () => {
    const { isCardBranch } = await import("../core/backend");
    expect(isCardBranch("feat/APP-1-voice-input", "APP-1")).toBe(true);
    expect(isCardBranch("fix/RESCUE-1-rescue", "RESCUE-1")).toBe(true);
    expect(isCardBranch("chore/ADOPT-2-catalog", "ADOPT-2")).toBe(true);
    expect(isCardBranch("feat/APP-10-other", "APP-1")).toBe(false);
    expect(isCardBranch("feat/XAPP-1-other", "APP-1")).toBe(false);
  });
});

describe("a card edited on GitHub while it runs (FIX-177)", () => {
  /** APP-1 as the heart listed it, holding its lease, with `copy` as a run's own copy of it. */
  async function running() {
    const t = setup({ respond: () => "ok" });
    const project = t.heart.projects.get("app");
    const card = Card.parse({
      ...newCard("APP-1"),
      project: "app",
      status: "in_progress",
      writeScope: ["src/**"],
      createdAt: "2026-12-01T00:00:00Z",
    });
    await t.backend.createCard(project, card);
    const copy = (await t.heart.cards(project))[0] as Card;
    t.heart.d.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      "app",
      "APP-1",
      "[]",
      "2026-12-01T00:00:00Z",
    );
    const edit = () => {
      const current = t.backend.cards.get("app/APP-1") as Card;
      t.backend.cards.set("app/APP-1", { ...current, writeScope: ["src/**", "docs/**"] });
    };
    const leased = () =>
      t.heart.d.db
        .get<{ scopes: string }>("SELECT scopes FROM leases WHERE card_id = ?", "APP-1")
        ?.scopes.match(/"glob":"[^"]*"/g);
    return { ...t, project, copy, edit, leased };
  }

  const wanted = ["src/**", "docs/**", "lib/a.ts"];

  it("keeps the edit, and the lease follows it, when the heart widens the scope before listing it", async () => {
    const t = await running();
    t.edit();
    const widened = await t.heart.widenScope(t.project, t.copy, ["lib/a.ts"], "needed");
    expect(widened.writeScope).toEqual(wanted);
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({ status: "in_progress", writeScope: wanted });
    expect(t.heart.cachedCard("app", "APP-1")?.writeScope).toEqual(wanted);
    expect(t.leased()).toEqual(wanted.map((g) => `"glob":"${g}"`));
  });

  it("keeps the edit when the run's copy is older than the heart's listing of it", async () => {
    const t = await running();
    t.edit();
    t.heart.reconciler.touched("app");
    await t.heart.cards(t.project);
    expect(t.leased()).toHaveLength(2);
    await t.heart.widenScope(t.project, t.copy, ["lib/a.ts"], "needed");
    expect(t.backend.cards.get("app/APP-1")?.writeScope).toEqual(wanted);
    expect(t.leased()).toEqual(wanted.map((g) => `"glob":"${g}"`));
  });

  it("keeps a second edit made after the listing the run's copy came from", async () => {
    const t = await running();
    const list = async () => {
      t.heart.reconciler.touched("app");
      return (await t.heart.cards(t.project))[0] as Card;
    };
    const change = (changes: Partial<Card>) =>
      t.backend.cards.set("app/APP-1", { ...(t.backend.cards.get("app/APP-1") as Card), ...changes });
    change({ title: "First", writeScope: ["src/**", "docs/**"] });
    const amended = await list();
    change({ title: "Second", writeScope: ["src/**"] });
    await t.heart.widenScope(t.project, amended, ["lib/a.ts"], "needed");
    expect(t.backend.cards.get("app/APP-1")).toMatchObject({
      title: "Second",
      writeScope: ["src/**", "lib/a.ts"],
    });
  });
});

describe("eval cases of the heart's own failures", () => {
  const RED_MAIN = "Main is red: CI fails on web's main at abc1234";

  /** APP-1, a fix of the title given, runs and merges: the merge commits its code and test on main. */
  async function mergedFix(title: string, checks?: () => Promise<{ ok: boolean; output: string }>) {
    const files = { "src/a.ts": "export const a = 1;\n", "src/a.test.ts": "expect(a).toBe(1);\n" };
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner") return "ok";
        if (opts.level === "investigator") return approve;
        mkdirSync(join(opts.cwd, "src"), { recursive: true });
        for (const [path, content] of Object.entries(files)) writeFileSync(join(opts.cwd, path), content);
        return report("done");
      },
    });
    const evalsDir = join(env.root, "evals");
    env.settings.update({ evals: { dir: evalsDir } });
    const replayed: string[] = [];
    env.heart.problemChecks = () => async (args) => {
      replayed.push(args.cwd);
      if (checks) return checks();
      return { ok: existsSync(join(args.cwd, "src/a.ts")), output: "" };
    };
    const merge = env.backend.merge.bind(env.backend);
    env.backend.merge = async (...args: Parameters<typeof merge>) => {
      await merge(...args);
      mkdirSync(join(env.code, "src"), { recursive: true });
      for (const [path, content] of Object.entries(files)) writeFileSync(join(env.code, path), content);
      git(env.code, "add", "-A");
      git(env.code, "commit", "-qm", "fix(APP-1): the fix");
    };
    const card = Card.parse({
      ...newCard("APP-1", { type: "fix", title }),
      project: "app",
      status: "ready",
      createdAt: new Date().toISOString(),
    });
    await env.backend.createCard(env.heart.projects.get("app"), card);
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    const comments = () =>
      env.backend.comments.map((c) => c.body).filter((b) => b.startsWith("### Eval case"));
    const status = () => env.heart.cachedCard("app", "APP-1")?.status;
    return { ...env, evalsDir, replayed, comments, status };
  }

  it("adds the case problem-<card> once the merge is recorded and says so on the issue", async () => {
    const t = await mergedFix(RED_MAIN);
    expect(t.status()).toBe("done");
    expect(existsSync(join(t.evalsDir, "cases/problem-APP-1/case.yaml"))).toBe(true);
    expect(t.comments()).toEqual([
      "### Eval case\n\nAdded the eval case `problem-APP-1` (holdout: yes) from this merge.",
    ]);
  });

  it("converts nothing for a card the heart did not file", async () => {
    const t = await mergedFix("Fix the login");
    expect(t.status()).toBe("done");
    expect(t.replayed).toEqual([]);
    expect(t.comments()).toEqual([]);
    expect(existsSync(t.evalsDir)).toBe(false);
  });

  it("keeps the merge and logs the card and the step when the conversion throws", async () => {
    const t = await mergedFix(RED_MAIN, () => Promise.reject(new Error("sandbox broke")));
    expect(t.status()).toBe("done");
    expect(t.logged).toContain('warn eval case of APP-1 failed at step "replaying the case": sandbox broke');
  });

  it("makes a case that a restart cut short", async () => {
    const t = await mergedFix(RED_MAIN, () => Promise.reject(new Error("the heart stopped")));
    t.db.kvSet("eval.problem.pending.app/APP-1", new Date().toISOString());
    t.heart.problemChecks = () => async (args) => ({
      ok: existsSync(join(args.cwd, "src/a.ts")),
      output: "",
    });
    t.heart.repairLeases();
    await t.heart.idle();
    expect(existsSync(join(t.evalsDir, "cases/problem-APP-1/case.yaml"))).toBe(true);
    expect(t.db.kvGet("eval.problem.pending.app/APP-1")).toBeNull();
  });
});

describe("a card's run history (HEART-146)", () => {
  const token = `ghp_${"a".repeat(36)}`;

  async function board(fang: () => string) {
    const t = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : fang()),
      writes: { "src/a.ts": "a\n" },
    });
    const { app } = createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.code, "no-ui"),
      settingsRepo: t.code,
      authDisabled: true,
    });
    const project = t.heart.projects.get("app");
    const seed = async (id: string) => {
      await t.backend.createCard(
        project,
        Card.parse({ ...newCard(id), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" }),
      );
      await t.heart.cards(project);
    };
    const get = async (path: string) => {
      const r = await app.request(path);
      return { status: r.status, body: (await r.json()) as unknown };
    };
    const history = async (id: string) => CardHistory.parse((await get(`/api/cards/app/${id}/history`)).body);
    const bite = async (id: string) => {
      expect(await t.heart.command("app", "bite", id)).toMatch(/^Next:/);
      await t.heart.idle();
    };
    return { ...t, project, seed, get, history, bite };
  }

  it("returns the attempts newest first, with the reasons masked", async () => {
    let runs = 0;
    const t = await board(() => report("blocked", { summary: `stop ${++runs}: bad token ${token}` }));
    await t.seed("APP-1");
    await t.bite("APP-1");
    await t.heart.setCardStatus(t.project, t.heart.cachedCard("app", "APP-1") as Card, "ready");
    await t.bite("APP-1");

    const { attempts } = await t.history("APP-1");
    expect(attempts.map((a) => a.outcome)).toEqual(["blocked", "blocked"]);
    expect(attempts[0]?.reason).toContain("stop 2");
    expect(attempts[1]?.reason).toContain("stop 1");
    expect(JSON.stringify(attempts)).not.toContain(token);
    expect(attempts[0]?.reason).toContain("[REDACTED GITHUB TOKEN]");
  });

  it("says why a blocked card is blocked in its latest attempt", async () => {
    const t = await board(() => report("blocked", { summary: "the API it needs does not exist" }));
    await t.seed("APP-1");
    await t.bite("APP-1");

    expect(t.backend.cards.get("app/APP-1")?.status).toBe("blocked");
    const history = await t.history("APP-1");
    expect(history.hasRun).toBe(true);
    expect(history.attempts[0]).toMatchObject({ outcome: "blocked" });
    expect(history.attempts[0]?.reason).toContain("the API it needs does not exist");
  });

  it("says why a card blocked outside any run is blocked", async () => {
    const t = await board(() => report("done"));
    await t.seed("APP-1");
    const card = t.heart.cachedCard("app", "APP-1") as Card;
    t.heart.recovery.record("app", "APP-1", "stalled", `no progress, token ${token}`, {
      kind: "digest",
      why: "no automatic retry",
    });
    await t.heart.setCardStatus(t.project, card, "blocked");

    const history = await t.history("APP-1");
    expect(history.hasRun).toBe(false);
    expect(history.attempts).toEqual([expect.objectContaining({ outcome: "blocked", sessions: [] })]);
    expect(history.attempts[0]?.reason).toContain("no progress, token [REDACTED GITHUB TOKEN]");
  });

  it("does not give a later block the reason of an earlier one", async () => {
    const t = await board(() => report("blocked", { summary: "the first stop" }));
    await t.seed("APP-1");
    await t.bite("APP-1");
    const card = () => t.heart.cachedCard("app", "APP-1") as Card;
    await new Promise((r) => setTimeout(r, 5));
    await t.heart.setCardStatus(t.project, card(), "ready");
    await new Promise((r) => setTimeout(r, 5));
    await t.heart.setCardStatus(t.project, card(), "blocked");

    const { attempts } = await t.history("APP-1");
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.reason).toContain("boros recorded no reason");
    expect(attempts[1]?.reason).toContain("the first stop");
  });

  it("marks on the board only the cards a fang or chew session worked on", async () => {
    const t = await board(() => report("done", { lessons: [] }));
    await t.seed("APP-1");
    await t.seed("APP-2");
    await t.bite("APP-1");

    const cards = BoardCard.array().parse((await t.get("/api/projects/app/cards")).body);
    expect(cards.map((c) => [c.id, c.hasRun ?? false])).toEqual([
      ["APP-1", true],
      ["APP-2", false],
    ]);
  });

  it("answers 404 naming an unknown project or card", async () => {
    const t = await board(() => report("done"));

    expect(await t.get("/api/cards/nope/APP-1/history")).toEqual({
      status: 404,
      body: { error: "there is no project nope, so no card APP-1" },
    });
    expect(await t.get("/api/cards/app/APP-9/history")).toEqual({
      status: 404,
      body: { error: "app has no card APP-9" },
    });
  });
});

describe("spec-backed cards wait for their spec (ADR 0036)", () => {
  const DIR = "specs/001-albums";

  it("does not start a phase card before its spec is on the default branch, and starts it once it is", async () => {
    let now = new Date("2026-12-13T12:00:00Z");
    const t = setup(
      {
        respond: (opts) => {
          if (opts.level === "planner") return "ok";
          if (opts.level === "investigator") return approve;
          mkdirSync(join(opts.cwd, "src"), { recursive: true });
          writeFileSync(join(opts.cwd, "src/albums.ts"), "albums\n");
          return report("done");
        },
      },
      undefined,
      { now: () => now },
    );
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        status: "ready",
        createdAt: now.toISOString(),
        spec: { dir: DIR, phase: "US1" },
      }),
    );
    const card = () => t.backend.cards.get("app/APP-1");
    const executors = () => t.fake.sessions.filter((o) => o.level === "executor");

    await t.heart.command("app", "eat");
    await t.heart.idle();
    await t.heart.specGate.idle();
    await t.heart.tick();
    await t.heart.idle();
    expect(executors()).toHaveLength(0);
    expect(card()?.status).toBe("ready");
    expect(t.heart.cardHold("app", card() as Card)).toBe(
      `its spec ${DIR} is not on web's default branch yet: it starts once the spec's docs pull request merges`,
    );
    // A bite cannot start it either.
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();
    expect(executors()).toHaveLength(0);

    // The docs pull request merges: the spec is on main.
    mkdirSync(join(t.code, DIR), { recursive: true });
    writeFileSync(join(t.code, DIR, "spec.md"), "# Albums\n");
    git(t.code, "add", "-A");
    git(t.code, "commit", "-qm", "docs: add the spec");
    now = new Date(now.getTime() + 61_000);
    expect(t.heart.specHold(card() as Card)).not.toBeNull();
    await t.heart.specGate.idle();
    expect(t.heart.specHold(card() as Card)).toBeNull();
    // The project kept eating while the card waited for its spec: the next tick starts it.
    await t.heart.tick();
    await until(() => card()?.status === "done");
    expect(executors()).toHaveLength(1);
  });

  it("starts a card without a spec as before", async () => {
    const t = setup({ respond: () => report("done") });
    const plain = Card.parse({ ...newCard("APP-2"), project: "app", status: "ready", createdAt: "x" });
    expect(t.heart.specHold(plain)).toBeNull();
  });
});

describe("routine heart events and the Boros Head chat (boros#1600)", () => {
  /** A project with its Boros Head open, one Ready card, and everything any chat message of that head says. */
  async function routine() {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner") return "ok";
        if (opts.level === "investigator") return approve;
        mkdirSync(join(opts.cwd, "src"), { recursive: true });
        writeFileSync(join(opts.cwd, "src/a.ts"), "a\n");
        return report("done", { lessons: [] });
      },
    });
    const head = t.heart.head("app");
    const published: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message" && m.message.sessionId === head.id) published.push(m.message.text);
    });
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-08T12:00:00Z" }),
    );
    /** What the Boros Head chat holds and what was published to it. */
    const inChat = () => [...t.heart.sessions.messages(head.id).map((m) => m.text), ...published];
    /** The narrations of one kind, as `what` texts, once the narrator read the whole log. */
    const narrated = async (kind: string) => {
      await t.heart.eventConsumers.idle();
      return t.heart.narrator
        .list(null, 1000)
        .filter((n) => n.kind === kind)
        .map((n) => n.what);
    };
    return { ...t, head, inChat, narrated };
  }

  it("narrates a card's start and merge and posts neither in the Boros Head chat", async () => {
    const t = await routine();
    await t.heart.command("app", "eat");
    await t.heart.idle();
    await until(() => t.backend.cards.get("app/APP-1")?.status === "done");

    expect(await t.narrated("card.status_changed")).toContain("card APP-1 moved from ready to in_progress.");
    expect((await t.narrated("card.merged")).some((what) => what.startsWith("card APP-1 was merged"))).toBe(
      true,
    );
    expect(t.inChat()).toEqual([]);
  });

  it("narrates an eat paused and resumed and posts neither in the Boros Head chat", async () => {
    const t = await routine();
    await t.heart.command("app", "bask");
    expect(await t.narrated("eat.changed")).toEqual(["Eating of app is paused."]);
    await t.heart.command("app", "eat");
    await t.heart.idle();

    expect(await t.narrated("eat.changed")).toContain("Eating of app is eating.");
    expect(t.inChat()).toEqual([]);
  });

  it("posts a stalled card's nudge and its kill-and-resume in the Boros Head chat, since no event narrates them", async () => {
    const t = await routine();
    const project = t.heart.projects.get("app");
    const [card] = await t.heart.cards(project);
    if (!card) throw new Error("the fixture's card is missing");
    await t.heart.command("app", "bask");
    const before = (await t.narrated("card.status_changed")).length;

    t.heart.stallNudge(project, card, "APP-1 has not moved for 40 minutes");
    t.heart.stallKillAndResume(project, card, "APP-1 has not moved for 50 minutes");
    // Neither changed the card's status: the log has nothing to narrate, so the chat says it.
    expect(await t.narrated("card.status_changed")).toHaveLength(before);
    const posted = t.heart.sessions.messages(t.head.id).map((m) => m.text);
    expect(posted).toEqual([
      "APP-1 has not moved for 40 minutes. boros nudges it: the next step kills and resumes its run.",
      "APP-1 has not moved for 50 minutes. boros killed and resumed its run.",
    ]);
  });

  it("posts the idle anomaly's start of a card in the Boros Head chat, since the launched card may not start", async () => {
    const t = await routine();
    const project = t.heart.projects.get("app");
    await t.heart.command("app", "bask");
    const before = (await t.narrated("card.status_changed")).length;

    // The anomaly check only launched the card: no start is in the log yet, and none may follow.
    t.heart.idleOutcome(project, { project: "app", outcome: "started", card: "APP-1" });
    expect(await t.narrated("card.status_changed")).toHaveLength(before);
    expect(t.heart.sessions.messages(t.head.id).map((m) => m.text)).toEqual([
      expect.stringMatching(/nothing running for \d+ minutes: the anomaly check started APP-1\.$/),
    ]);
  });
});
