import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import type { Heart } from "../heart";
import { createApp } from "../server/app";

afterEach(stopHeart);

describe("interview questions (ADR 0021)", () => {
  const asking = (body: string) => `Some questions.\n\`\`\`boros-questions\n${body}\n\`\`\``;
  const valid = asking(
    JSON.stringify({
      groups: [
        {
          title: "Storage",
          questions: [
            {
              id: "db",
              text: "Which database?",
              options: [{ label: "SQLite" }, { label: "Postgres" }],
              recommended: 0,
              reason: "No extra service.",
            },
          ],
        },
      ],
    }),
  );

  async function ask(answer: string) {
    const heard: string[] = [];
    const t = setup({
      respond: (_opts, text) => {
        heard.push(text);
        return heard.length === 1 ? answer : "ok";
      },
    });
    const published: ReturnType<Heart["sessions"]["messages"]> = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") published.push(m.message);
    });
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "plan");
    return { ...t, head, heard, published };
  }

  it("publishes and lists a head's questions without adding combinations", async () => {
    const t = await ask(valid);
    const published = t.published.find((m) => m.role === "assistant");
    expect(published?.questions).toMatchObject([{ title: "Storage" }]);
    expect(published?.questions?.[0]).not.toHaveProperty("combinations");
    const listed = t.heart.sessions.messages(t.head.id).find((m) => m.role === "assistant");
    expect(listed?.questions).toStrictEqual(published?.questions);
    expect(listed?.text).toBe(valid);
  });

  it("adds no field to a message without the block", async () => {
    const t = await ask("Just talking.");
    expect([...t.published, ...t.heart.sessions.messages(t.head.id)].some((m) => "questions" in m)).toBe(
      false,
    );
    await t.heart.chat(t.head.id, "next");
    expect(t.heard.at(-1)).toBe("next");
  });

  it("shows an invalid block as text and tells the head what is wrong with its next input", async () => {
    const t = await ask(asking('{"groups": []}'));
    expect(t.heart.sessions.messages(t.head.id).some((m) => "questions" in m)).toBe(false);
    await t.heart.chat(t.head.id, "next");
    expect(t.heard.at(-1)).toContain("Questions block rejected: groups: ");
    expect(t.heard.at(-1)).toMatch(/next$/);
  });

  it("reports bad JSON in a block", async () => {
    const t = await ask(asking("{"));
    await t.heart.chat(t.head.id, "next");
    expect(t.heard.at(-1)).toContain("Questions block rejected: invalid JSON: ");
  });

  it("passes the user's answer to the head as an ordinary message", async () => {
    const t = await ask(valid);
    const answer = "db: Postgres";
    await t.heart.chat(t.head.id, answer);
    expect(t.heard.at(-1)).toBe(answer);
    const stored = t.heart.sessions.messages(t.head.id).find((m) => m.text === answer);
    expect(stored?.role).toBe("user");
    expect(stored && "questions" in stored).toBe(false);
  });
});

describe("the decision ledger (ADR 0025)", () => {
  const decisionBlock = (extra: Record<string, unknown> = {}) =>
    `Researched.\n\`\`\`boros-decision\n${JSON.stringify({
      kind: "database",
      options: ["sqlite", "postgres"],
      choice: "postgres",
      rationale: "it scales",
      sources: ["https://example.com/postgres"],
      confidence: "medium",
      reversalCost: "high",
      door: "two-way",
      ...extra,
    })}\n\`\`\``;

  /**
   * One card whose fang asks once (the given report), then finishes. Research sessions are the ones with web tools;
   * `research` answers them.
   */
  function ledgerSetup(
    ask: Record<string, unknown>,
    research: (text: string) => string = () => decisionBlock(),
    cards = [newCard("APP-1")],
    extra: { researchTokenCap?: number } = {},
  ) {
    const fangHeard: string[] = [];
    const researchHeard: string[] = [];
    const asked = new Set<string>();
    const env = setup(
      {
        respond: (opts, text) => {
          if (opts.level === "planner")
            return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
          if (opts.allowWebSearch) {
            researchHeard.push(text);
            return research(text);
          }
          if (opts.level === "investigator") return approve;
          fangHeard.push(text);
          if (!asked.has(opts.cwd)) {
            asked.add(opts.cwd);
            return report(String(ask.status ?? "needs_decision"), { lessons: [], ...ask });
          }
          return report("done", { lessons: [] });
        },
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      extra,
    );
    const statuses: string[] = [];
    env.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") statuses.push(m.status);
    });
    return { ...env, fangHeard, researchHeard, statuses };
  }

  const dbQuestion = {
    question: "Which database?",
    options: ["sqlite", "postgres"],
    recommendation: "sqlite",
    kind: "database",
  };

  it("researches a fang's decision, stores it provisionally and resumes the fang without the user", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(env.statuses).not.toContain("needs_decision");
    const notified = env.heart.notifier.list().map((n) => n.event);
    expect(notified).not.toContain("card.needs_decision");
    expect(notified).not.toContain("card.research_request");
    const [decision] = env.heart.decisions.list("app", "APP-1");
    expect(decision).toMatchObject({
      id: "D-1",
      card: "APP-1",
      kind: "database",
      question: "Which database?",
      options: ["sqlite", "postgres"],
      choice: "postgres",
      rationale: "it scales",
      sources: ["https://example.com/postgres"],
      confidence: "medium",
      reversalCost: "high",
      door: "two-way",
      status: "provisional",
      origin: "research",
    });
    expect(env.fangHeard[1]).toContain("postgres");
    expect(env.fangHeard[1]).toContain("D-1");
  });

  it("runs the research read-only, with the runtime's web tools as its only network", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const research = env.fake.sessions.find((o) => o.allowWebSearch && o.level !== "planner");
    expect(research?.level).toBe("investigator");
    expect(research?.sandbox.writable).toEqual([]);
    expect(research?.sandbox.allowedDomains).toEqual([]);
    expect(env.heart.sessions.list("app").find((s) => s.kind === "research")?.state).toBe("ended");
  });

  it("answers a research_request the same way", async () => {
    const env = ledgerSetup({ status: "research_request", question: "Which database scales best?" });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(env.statuses).not.toContain("needs_decision");
    expect(env.heart.notifier.list().map((n) => n.event)).not.toContain("card.research_request");
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      question: "Which database scales best?",
      choice: "postgres",
    });
  });

  it("records its best answer with low confidence when the research exceeds its token cap", async () => {
    const env = ledgerSetup(dbQuestion, () => decisionBlock({ confidence: "high" }), [newCard("APP-1")], {
      researchTokenCap: 100,
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      choice: "postgres",
      confidence: "low",
    });
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("keeps the fang's recommendation with low confidence when a capped research has no answer", async () => {
    const env = ledgerSetup(dbQuestion, () => "still reading", [newCard("APP-1")], { researchTokenCap: 100 });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.researchHeard).toHaveLength(1);
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      options: ["sqlite", "postgres"],
      choice: "sqlite",
      confidence: "low",
    });
  });

  it("still waits for the user on a one-way door's irreversible final step", async () => {
    const env = ledgerSetup({ ...dbQuestion, irreversible: true });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-1")?.status === "needs_decision");
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("needs_decision");
    expect(env.researchHeard).toHaveLength(0);
    // A one-way door's last step is time sensitive (ADR 0026).
    expect(env.heart.notifier.list().map((n) => n.event)).toContain("card.one_way_door");
    env.heart.runner.cancel("app", "APP-1", "test over");
    await env.heart.idle();
  });

  it("makes each decision of a fang's final report a provisional link, posted on the issue only", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    // The default report lists "used X"; it is recorded once although the fang reported it in every round.
    const reported = env.heart.decisions.list("app", "APP-1").filter((d) => d.origin === "report");
    expect(reported).toEqual([
      expect.objectContaining({ question: "used X", choice: "used X", status: "provisional" }),
    ]);
    const posted = env.backend.comments.filter((c) => /### boros decision D-\d+/.test(c.body));
    expect(posted.map((c) => c.card)).toEqual(["APP-1", "APP-1"]);
    expect(git(env.code, "log", "--all", "-p").includes("boros decision")).toBe(false);
  });

  it("accepts a link from the app and the CLI", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
      cliToken: "a".repeat(64),
    });
    const listed = await app.request("/api/projects/app/decisions?card=APP-1");
    expect(((await listed.json()) as unknown[]).length).toBe(2);
    const accepted = await app.request("/api/decisions/D-1/accept", { method: "POST" });
    expect(await accepted.json()).toMatchObject({ id: "D-1", status: "accepted" });
    const cli = await app.request("/api/cli/decisions/accept", {
      method: "POST",
      headers: { authorization: `Bearer ${"a".repeat(64)}`, "content-type": "application/json" },
      body: JSON.stringify({ id: "D-2" }),
    });
    expect(await cli.json()).toMatchObject({ reply: "D-2 accepted: used X" });
    expect(env.heart.decisions.ledger.get("D-2")?.status).toBe("accepted");
  });

  it("swaps a link: a superseding record, linked both ways, and a near-term backlog card", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const before = env.heart.decisions.ledger.get("D-1");
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: { valid: () => true, elevated: () => false } as never,
      uiDist: join(env.root, "no-ui"),
      settingsRepo: env.paths.settingsRepo,
    });
    const res = await app.request("/api/decisions/D-1/swap", { method: "POST" });
    expect(res.status).toBe(200);
    const old = env.heart.decisions.ledger.get("D-1");
    const replacement = env.heart.decisions.list("app").find((d) => d.supersedes === "D-1");
    expect(replacement).toMatchObject({ choice: "sqlite", origin: "swap", swapCard: "DEC-1" });
    expect(old).toEqual({ ...before, supersededBy: replacement?.id });
    expect(env.backend.cards.get("app/DEC-1")).toMatchObject({ status: "backlog", backlog: "near-term" });
  });

  it("leaves a decision unswapped when its backlog card cannot be created, so the swap can be retried", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    const before = env.heart.decisions.ledger.get("D-1");
    const count = env.heart.decisions.list("app").length;
    const create = env.backend.createCard.bind(env.backend);
    env.backend.createCard = async () => {
      throw new Error("GitHub is down");
    };
    await expect(env.heart.decisions.swap("D-1")).rejects.toThrow(/D-1 was not swapped.*GitHub is down/);
    expect(env.heart.decisions.ledger.get("D-1")).toEqual(before);
    expect(env.heart.decisions.list("app")).toHaveLength(count);
    env.backend.createCard = create;
    const r = await env.heart.decisions.swap("D-1");
    expect(r.replacement).toMatchObject({ supersedes: "D-1", choice: "sqlite", swapCard: r.card.id });
    expect(env.heart.decisions.ledger.get("D-1")?.supersededBy).toBe(r.replacement.id);
  });

  it("refuses to swap to the same choice or a decision already swapped", async () => {
    const env = ledgerSetup(dbQuestion);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    await expect(env.heart.decisions.swap("D-1", "postgres")).rejects.toThrow(/already chose/);
    await env.heart.decisions.swap("D-1");
    await expect(env.heart.decisions.swap("D-1")).rejects.toThrow(/already swapped/);
  });

  it("gives a later research of the same kind the user's swap as a learned preference", async () => {
    const env = ledgerSetup(dbQuestion, () => decisionBlock(), [newCard("APP-1"), newCard("APP-2")]);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite", "APP-1");
    await env.heart.idle();
    await env.heart.decisions.swap("D-1");
    await env.heart.command("app", "bite", "APP-2");
    await env.heart.idle();
    expect(env.researchHeard).toHaveLength(2);
    expect(env.researchHeard[0]).not.toContain("Learned preferences");
    expect(env.researchHeard[1]).toContain("Learned preferences");
    expect(env.researchHeard[1]).toContain('rejected "postgres" for "sqlite"');
  });
});

describe("the judge", () => {
  const judgement = (...answers: Array<Record<string, unknown>>) =>
    `Judged.\n\`\`\`boros-judgement\n${JSON.stringify({ answers })}\n\`\`\``;
  const decide = (id: string, choice: string) => ({
    id,
    verdict: "decide",
    choice,
    rationale: "the project keeps storage built in",
    confidence: "high",
    reversalCost: "low",
    door: "two-way",
  });
  const research = `Researched.\n\`\`\`boros-decision\n${JSON.stringify({
    options: ["sqlite", "postgres"],
    choice: "postgres",
    rationale: "it scales",
    confidence: "medium",
    reversalCost: "high",
    door: "two-way",
  })}\n\`\`\``;
  const isJudge = (o: { instructions: string }) => o.instructions.includes("You are the boros judge");
  const dbQuestion = {
    question: "Which database?",
    options: ["sqlite", "postgres"],
    recommendation: "sqlite",
    kind: "database",
  };

  /**
   * A card whose fang asks `asks` times (the given report), then finishes, or reports `blocked` once told to split.
   * `judge` answers the judge's turns; research sessions (web tools) always answer postgres.
   */
  function judgeSetup(ask: Record<string, unknown>, judge: (text: string) => string, asks = 1) {
    const fangHeard: string[] = [];
    const judgeHeard: string[] = [];
    const researchHeard: string[] = [];
    const turns = new Map<string, number>();
    const env = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (isJudge(opts)) {
          judgeHeard.push(text);
          return judge(text);
        }
        if (opts.allowWebSearch) {
          researchHeard.push(text);
          return research;
        }
        if (opts.level === "investigator") return approve;
        fangHeard.push(text);
        if (text.includes("split this card")) return report("blocked", { summary: "split: APP-1a, APP-1b" });
        const n = turns.get(opts.cwd) ?? 0;
        turns.set(opts.cwd, n + 1);
        return n < asks ? report("needs_decision", { lessons: [], ...ask }) : report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    const statuses: string[] = [];
    env.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") statuses.push(m.status);
    });
    return { ...env, fangHeard, judgeHeard, researchHeard, statuses };
  }

  async function bite(env: ReturnType<typeof judgeSetup>) {
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
  }

  it("decides a fang's question from the question and the card only, and the fang continues", async () => {
    const env = judgeSetup(dbQuestion, () => judgement(decide("q", "sqlite")));
    await bite(env);
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(env.statuses).not.toContain("needs_decision");
    expect(env.researchHeard).toHaveLength(0);
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      id: "D-1",
      question: "Which database?",
      options: ["sqlite", "postgres"],
      choice: "sqlite",
      origin: "judge",
      status: "provisional",
    });
    expect(env.fangHeard[1]).toContain("D-1");
    const [prompt] = env.judgeHeard;
    expect(prompt).toContain("Which database?");
    expect(prompt).toContain("Card APP-1");
    expect(prompt).toContain("it works");
    // Never the fang's transcript: its report text and its brief stay out.
    expect(prompt).not.toContain("Working on it.");
    expect(prompt).not.toContain("implement-card");
  });

  it("gives the inspector to heads, the judge and rescue, and never to fangs or reviewers (ADR 0049)", async () => {
    const inspected: string[][] = [];
    const env = setup({
      inspect: (opts, text) =>
        opts.level === "planner" && text.endsWith("Which cards are there?")
          ? [{ tool: "inspect_card", input: { id: "APP-1" } }]
          : undefined,
      respond: (opts, text, _turn, outputs) => {
        if (opts.level === "planner") {
          if (outputs && outputs.length > 0) inspected.push(outputs);
          return text.endsWith("plan")
            ? `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``
            : "Noted.";
        }
        if (isJudge(opts)) return judgement(decide("q", "sqlite"));
        if (opts.level === "investigator") return approve;
        return text.includes("Which database?") || text.includes("D-1")
          ? report("done", { lessons: [] })
          : report("needs_decision", { lessons: [], ...dbQuestion });
      },
      writes: { "src/a.ts": "a\n" },
    });
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await env.heart.idle();
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
    const rescue = await env.heart.startRescue("app", "pnpm fails in every card");
    const head = env.heart.head("app");
    await env.heart.chat(head.id, "Which cards are there?");

    const names = (o: { inspector?: Array<{ name: string }> }) => o.inspector?.map((t) => t.name) ?? [];
    const all = ["inspect_cards", "inspect_card", "inspect_session_messages", "inspect_card_sessions"];
    const heads = env.fake.sessions.filter((o) => o.level === "planner");
    const judges = env.fake.sessions.filter(isJudge);
    const rescues = env.fake.sessions.filter((o) => o.cwd === rescue.worktree);
    const fangs = env.fake.sessions.filter((o) => o.level === "executor" && o.cwd !== rescue.worktree);
    const chews = env.fake.sessions.filter((o) => o.level === "investigator" && !isJudge(o));
    for (const group of [heads, judges, rescues, fangs, chews]) expect(group.length).toBeGreaterThan(0);
    for (const o of [...heads, ...judges, ...rescues]) expect(names(o)).toEqual(expect.arrayContaining(all));
    for (const o of [...fangs, ...chews]) expect(o.inspector).toBeUndefined();

    // The head's call reached the heart's card cache and the answer reached the head.
    expect(env.fake.inspections.at(-1)).toMatchObject({ tool: "inspect_card", input: { id: "APP-1" } });
    expect(JSON.parse(inspected.at(-1)?.[0] ?? "{}")).toMatchObject({
      id: "APP-1",
      status: "done",
      attempts: 1,
    });
  });

  it("runs read-only, without network, on the model set for its role", async () => {
    const env = judgeSetup(dbQuestion, () => judgement(decide("q", "sqlite")));
    env.settings.update({ roles: { judge: [{ runtime: "fake", tier: "fast" }] } });
    await bite(env);
    const opts = env.fake.sessions.find(isJudge);
    expect(opts?.level).toBe("investigator");
    expect(opts?.allowWebSearch).toBe(false);
    expect(opts?.sandbox.writable).toEqual([]);
    const session = env.heart.sessions.list("app").find((s) => s.kind === "judge");
    expect(session).toMatchObject({ role: "judge", tier: "fast", state: "ended" });
  });

  it("starts a research session when the judge asks for one", async () => {
    const env = judgeSetup(dbQuestion, () =>
      judgement({ id: "q", verdict: "research", why: "needs sources" }),
    );
    await bite(env);
    expect(env.researchHeard).toHaveLength(1);
    expect(env.heart.decisions.list("app", "APP-1")[0]).toMatchObject({
      choice: "postgres",
      origin: "research",
    });
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("done");
  });

  it("leaves only an irreducible question to the user", async () => {
    const env = judgeSetup(dbQuestion, () =>
      judgement({ id: "q", verdict: "user", why: "drops production data" }),
    );
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-1")?.status === "needs_decision");
    expect(env.heart.notifier.list().map((n) => n.event)).toContain("card.needs_decision");
    expect(env.heart.decisions.list("app", "APP-1")).toHaveLength(0);
    env.heart.runner.cancel("app", "APP-1", "test over");
    await env.heart.idle();
  });

  it("never approves an irreducible action, whatever the judge says", async () => {
    const env = judgeSetup(
      { question: "Publish version 2.0 to npm?", options: ["yes", "no"], recommendation: "yes" },
      () => judgement(decide("q", "yes")),
    );
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-1")?.status === "needs_decision");
    expect(env.judgeHeard).toHaveLength(0);
    expect(env.heart.decisions.list("app", "APP-1")).toHaveLength(0);
    env.heart.runner.cancel("app", "APP-1", "test over");
    await env.heart.idle();
  });

  it("switches a card denied 3 times in a row to research, then to a split proposal, without waiting", async () => {
    const env = judgeSetup(
      { question: "May I change the public API?", options: ["yes", "no"] },
      () => judgement({ id: "q", verdict: "deny", why: "the card keeps the contract" }),
      10,
    );
    await bite(env);
    expect(env.judgeHeard).toHaveLength(6);
    expect(env.researchHeard).toHaveLength(1);
    expect(env.fangHeard[1]).toContain("denied your request");
    expect(env.fangHeard.at(-1)).toContain("split this card");
    expect(env.statuses).not.toContain("needs_decision");
    expect(env.backend.cards.get("app/APP-1")?.status).toBe("blocked");
  });

  it("lists each judge decision of the card in its pull request with its link id", async () => {
    const env = judgeSetup(dbQuestion, () => judgement(decide("q", "sqlite")));
    const bodies: string[] = [];
    const open = env.backend.openPullRequest.bind(env.backend);
    Object.assign(env.backend, {
      openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
        bodies.push(args[5]);
        return open(args[0], args[1], args[2]);
      },
    });
    await bite(env);
    expect(bodies[0]).toContain("### Assumptions");
    expect(bodies[0]).toMatch(
      /- D-1 \(provisional, judge, confidence high\): sqlite — for: Which database\?/,
    );
    expect(bodies[0]).toMatch(/- D-2 \(provisional, report/);
  });

  describe("in a head chat", () => {
    const questions = (...qs: Array<{ id: string; text: string; options: string[] }>) =>
      `Some questions.\n\`\`\`boros-questions\n${JSON.stringify({
        groups: [
          {
            title: "Storage",
            questions: qs.map((q) => ({
              ...q,
              options: q.options.map((label) => ({ label })),
              recommended: 0,
              reason: "simplest",
            })),
          },
        ],
      })}\n\`\`\``;
    const db = { id: "db", text: "Which database?", options: ["SQLite", "Postgres"] };

    function chatSetup(asked: string, judge: (text: string) => string) {
      const headHeard: string[] = [];
      const judgeHeard: string[] = [];
      const env = setup({
        respond: (opts, text) => {
          if (isJudge(opts)) {
            judgeHeard.push(text);
            return judge(text);
          }
          headHeard.push(text);
          return headHeard.length === 1 ? asked : "Thanks, planning now.";
        },
      });
      const head = env.heart.head("app");
      return { ...env, head, headHeard, judgeHeard };
    }

    it("is manual when the user starts it: the questions wait for the user", async () => {
      const env = chatSetup(questions(db), () => judgement(decide("db", "Postgres")));
      expect(env.heart.sessions.get(env.head.id)?.chatMode).toBe("manual");
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard).toHaveLength(0);
      expect(env.headHeard).toHaveLength(1);
    });

    it("in autonomous mode, the judge answers every question as the user would and nobody asks the user", async () => {
      const env = chatSetup(
        questions(db, { id: "cache", text: "Which cache?", options: ["none", "redis"] }),
        (text) =>
          text.includes("Which database?")
            ? judgement(decide("db", "Postgres"), { id: "cache", verdict: "research", why: "needs sources" })
            : "",
      );
      const { app } = createApp({
        heart: env.heart,
        settings: env.settings,
        passkeys: { valid: () => true, elevated: () => false } as never,
        uiDist: join(env.root, "no-ui"),
        settingsRepo: env.paths.settingsRepo,
      });
      const res = await app.request(`/api/sessions/${env.head.id}/mode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "autonomous" }),
      });
      expect(await res.json()).toMatchObject({ id: env.head.id, chatMode: "autonomous" });
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard).toHaveLength(1);
      // The research session is the fake session with web tools that is not the head: it answers with an echo,
      // so its fallback keeps the head's recommendation.
      expect(env.headHeard.at(-1)).toMatch(/Which database\?: Postgres\nWhich cache\?: none$/);
      const decisions = env.heart.decisions.list("app", "interview");
      expect(decisions.map((d) => [d.choice, d.origin, d.status])).toEqual([
        ["Postgres", "judge", "provisional"],
        ["none", "research", "provisional"],
      ]);
      expect(env.heart.notifier.list().map((n) => n.event)).not.toContain("head.question");
    });

    it("follows a mode switched in the chat for the next questions block", async () => {
      const env = chatSetup(questions(db), () => judgement(decide("db", "Postgres")));
      env.heart.setChatMode(env.head.id, "autonomous");
      env.heart.setChatMode(env.head.id, "manual");
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard).toHaveLength(0);
      expect(env.headHeard).toHaveLength(1);
    });

    it("keeps an irreducible question for the user and answers the rest", async () => {
      const env = chatSetup(
        questions(db, { id: "key", text: "Provide the production API key now?", options: ["yes", "later"] }),
        () => judgement(decide("db", "SQLite"), decide("key", "yes")),
      );
      env.heart.setChatMode(env.head.id, "autonomous");
      await env.heart.chat(env.head.id, "plan");
      expect(env.judgeHeard[0]).not.toContain("API key");
      expect(env.headHeard.at(-1)).toContain("Which database?: SQLite");
      expect(env.headHeard.at(-1)).not.toContain("API key?: yes");
      expect(env.heart.decisions.list("app", "interview").map((d) => d.choice)).toEqual(["SQLite"]);
      expect(env.heart.notifier.list().map((n) => n.event)).toContain("head.question");
    });
  });
});
