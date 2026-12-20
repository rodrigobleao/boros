import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  createCards,
  git,
  newCard,
  report,
  setup,
  stopHeart,
  until,
} from "../../../test/heart-setup";
import { SupervisedSessions } from "../../runtimes/supervised";
import { hosted } from "../../runtimes/supervisor-process";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type RuntimeAdapter,
  type StartOptions,
} from "../../runtimes/types";

afterEach(stopHeart);

/** A fake runtime whose turns end only when the test says so. */
class GatedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  readonly sessions: Array<{ opts: StartOptions; received: string[]; events: Channel<AgentEvent> }> = [];

  async status() {
    return { installed: true, version: "gated", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    const session = { opts, received: [] as string[], events: new Channel<AgentEvent>() };
    this.sessions.push(session);
    session.events.push({ type: "session", runtimeSessionId: `gated-${this.sessions.length}` });
    return {
      events: session.events,
      send: (text) => session.received.push(text),
      interrupt: async () => {},
      close: () => session.events.close(),
    };
  }

  fang() {
    return this.sessions.filter((s) => s.opts.level === "executor").at(-1);
  }

  answer(text: string): void {
    const events = this.fang()?.events;
    events?.push({ type: "text", text });
    events?.push({
      type: "result",
      isError: false,
      text,
      costUsd: 0.01,
      durationMs: 5,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    });
  }
}

function supervised() {
  const runtime = new GatedRuntime();
  const host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
  const connect = () =>
    new SupervisedSessions(async () => {
      const { host: end, client } = memoryLink();
      host.connect(end);
      return new SupervisorClient(client);
    });
  return { runtime, connect, crash: () => host.stop() };
}

/** A card whose fang is in its first turn, under the session supervisor. */
async function runningCard() {
  const s = supervised();
  const t = setup({}, undefined, { supervisor: s.connect() });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
  );
  await t.heart.command("app", "bite", "APP-1");
  await until(() => (s.runtime.fang()?.received.length ?? 0) > 0);
  const fang = t.db.get<{ id: string }>("SELECT id FROM sessions WHERE kind = 'fang' AND card_id = 'APP-1'");
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  const comments = () => t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
  return { ...t, s, fangId: fang?.id ?? "", status, comments };
}

describe("a card whose fang session is lost mid-run", () => {
  it("is stopped as a crash that says the session was lost", async () => {
    const t = await runningCard();

    t.s.crash();
    await t.heart.idle();

    expect(t.status()).toBe("blocked");
    expect(t.comments().join("\n")).toContain("The fang's session was lost");
  });

  it("keeps the fang's uncommitted work on the card's branch", async () => {
    const t = await runningCard();
    const cwd = t.s.runtime.fang()?.opts.cwd ?? "";
    writeFileSync(join(cwd, "src-note.txt"), "half done\n");

    t.s.crash();
    await t.heart.idle();

    const branch = t.db.kvGet("branch:app/APP-1") ?? "";
    expect(git(t.code, "show", `${branch}:src-note.txt`)).toContain("half done");
  });

  it("is stopped when the session was lost while the card waited for the user", async () => {
    const t = await runningCard();
    t.s.runtime.answer(
      '```boros-report\n{"status": "needs_decision", "summary": "s", "question": "Publish?", "options": ["yes", "no"], "recommendation": "no", "kind": "publish", "irreversible": true}\n```',
    );
    await until(() => t.status() === "needs_decision");

    t.s.crash();
    await until(() => t.heart.sessions.isLost(t.fangId));
    await t.heart.chat(t.fangId, "yes");
    await t.heart.idle();

    expect(t.status()).toBe("blocked");
    expect(t.comments().join("\n")).toContain("The fang's session was lost");
  });
});

describe("the turns of a fang after review rounds", () => {
  const facts = "Related cards (from boros, fetched now)";

  it("leaves out the related cards already sent and keeps the findings, with the branch and pull request", async () => {
    const fixes: string[] = [];
    let reviews = 0;
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "investigator") {
          if (opts.instructions.includes("You are the boros review verifier"))
            return `\`\`\`boros-verification\n${JSON.stringify({ findings: [{ finding: 1, confirmed: true, why: "seen" }] })}\n\`\`\``;
          const round = reviews++;
          const finding = {
            severity: "blocking",
            file: "src/a.ts",
            line: 1,
            summary: `say more (${round})`,
            evidence: "1: a",
          };
          return round < 2
            ? `\`\`\`boros-verdict\n${JSON.stringify({ verdict: "changes", findings: [finding] })}\n\`\`\``
            : approve;
        }
        if (opts.level === "planner") return "ok";
        if (text.includes("The review requested changes")) fixes.push(text);
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
    });
    t.settings.update({ quality: { maxReviewRounds: 3 } });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1"),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
        acceptance: ["it follows APP-2, APP-3 and APP-4"],
      }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await t.heart.idle();

    expect(fixes).toHaveLength(2);
    const [first, second] = fixes as [string, string];
    console.info(`retry turn after a review round: ${first.length} characters, then ${second.length}`);
    expect(first).toContain(facts);
    expect(second).not.toContain(facts);
    expect(second).toContain("say more");
    expect(second).toMatch(/PR #\d+/);
    expect(second).toContain("Constitution");
    expect(second.length).toBeLessThanOrEqual(first.length * 0.7);
    const sent = t.fake.messages.map((m) => m.text);
    expect(sent.filter((m) => m.includes(facts))).toHaveLength(1);
  });
});

describe("a runtime that does not open", () => {
  const caps = {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  };
  const fakeAi = (id: string, roles: Array<"fang" | "chew">, runtime: "fake" | "codex" = "fake") => ({
    id,
    runtime,
    model: id,
    family: id.startsWith("chew") ? `family-${id}` : "fakes",
    authKind: "local" as const,
    capabilities: caps,
    roles,
    riskCeiling: "high" as const,
  });

  function routed(broken: string, ais: ReturnType<typeof fakeAi>[]) {
    const t = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
      unavailable: (opts) => (opts.model === broken ? "unreachable" : undefined),
    });
    t.settings.update({ ais: [...ais, ...t.settings.get().ais] });
    return t;
  }
  const notices = (t: ReturnType<typeof routed>) =>
    t.heart.notifier.list().filter((n) => n.title.endsWith("does not open"));

  it("rests the fang's AI, continues the card on the next AI and notifies once with the runtime's words", async () => {
    const t = routed("fang-a", [fakeAi("fang-a", ["fang"]), fakeAi("fang-b", ["fang"])]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    await until(() => notices(t).length > 0);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "executor").map((o) => o.model)).toEqual([
      "fang-a",
      "fang-b",
    ]);
    expect(t.heart.sessions.cooldowns.cooling("fang-a")).toBe(true);
    expect(notices(t)).toHaveLength(1);
    expect(notices(t)[0]?.body).toContain("Unavailable: unreachable.");
    expect(t.backend.comments.some((c) => c.body.includes("crash"))).toBe(false);
  });

  /** A reviewer entry whose runtime has no adapter in the test heart: routing passes over it as not installed. */
  const missingAi = (id: string) => fakeAi(id, ["chew"], "codex");
  const missing = (t: ReturnType<typeof routed>) =>
    t.heart.notifier.list().filter((n) => n.title === "codex does not open");
  /** A Ready card straight on the backend, bitten and run to its end. */
  async function runCard(t: ReturnType<typeof routed>, id: string) {
    await t.backend.createCard(
      t.heart.projects.get("app"),
      Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", id);
    await until(() => t.backend.cards.get(`app/${id}`)?.status === "done");
  }

  it("tells a reviewer whose runtime is not installed once, not again each time its rest ends", async () => {
    const t = routed("none", [fakeAi("fang-a", ["fang"]), missingAi("chew-x"), fakeAi("chew-b", ["chew"])]);
    t.settings.update({ runtimes: { codex: { enabled: true } } });
    await runCard(t, "APP-1");
    expect(t.heart.sessions.cooldowns.cooling("chew-x")).toBe(true);
    // Its rest ends (routing.cooldownMinutes later); the next review passes over it again, and rests it again. A
    // review's notice waits for the next fang turn, and a repeated heart.problem is held as one incident: read what
    // the second review queued (APP-2's fang told APP-1's review's notice).
    t.heart.sessions.cooldowns.rest("chew-x", new Date(0));
    await runCard(t, "APP-2");
    expect(missing(t)).toHaveLength(1);
    expect(t.heart.sessions.cooldowns.cooling("chew-x")).toBe(true);
    expect(t.heart.sessions.takeRestNotices()).toEqual([]);
  });

  it("links a rest notice to the page of the project whose session found it, whichever project tells it", async () => {
    const t = routed("none", [fakeAi("fang-a", ["fang"]), missingAi("chew-x"), fakeAi("chew-b", ["chew"])]);
    t.settings.update({ runtimes: { codex: { enabled: true } } });
    // Another project's review session finds chew-x missing; app's card is the next to tell the heart's queue.
    t.heart.sessions.start({
      project: "other",
      kind: "chew",
      role: "chew",
      risk: "low",
      title: "Review OTH-1",
      cardId: "OTH-1",
      cwd: t.paths.home,
      level: "investigator",
      instructions: "Review.",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
    await runCard(t, "APP-1");
    await until(() => missing(t).length > 0);
    expect(missing(t).map((n) => n.url)).toEqual(["/p/other"]);
  });

  // That a second failure while the AI rests is no news is SessionManager's to prove (manager.test.ts).
  it("notifies when a reviewer's runtime does not open", async () => {
    const t = routed("chew-a", [
      fakeAi("fang-a", ["fang"]),
      fakeAi("chew-a", ["chew"]),
      fakeAi("chew-b", ["chew"]),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    await until(() => notices(t).length > 0);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(notices(t)).toHaveLength(1);
  });
});
