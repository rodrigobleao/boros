import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import { SupervisedSessions } from "../runtimes/supervised";
import { hosted } from "../runtimes/supervisor-process";
import { type AgentEvent, type AgentSession, Channel, type RuntimeAdapter } from "../runtimes/types";

afterEach(stopHeart);

const MIGRATION = "src/db/migrations/0001-initial.ts";
/** APP-1's scope as an old refresh left it: it holds an existing migration, so APP-2 waits. */
const STALE = ["src/a.ts", MIGRATION];
const NARROWED = ["src/a.ts"];

async function addCards(t: ReturnType<typeof setup>) {
  const project = t.heart.projects.get("app");
  // The migration exists on disk: editing it is exclusive (ADR 0057).
  const repo = project.repos[0]?.path ?? "";
  mkdirSync(dirname(join(repo, MIGRATION)), { recursive: true });
  writeFileSync(join(repo, MIGRATION), "export const migration = {};\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "migration");
  for (const [id, writeScope] of [
    ["APP-1", STALE],
    ["APP-2", [MIGRATION]],
  ] as const)
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard(id),
        project: "app",
        status: "ready",
        createdAt: "2026-01-01T00:00:00Z",
        writeScope,
      }),
    );
  return project;
}

function leaseOf(t: ReturnType<typeof setup>, card: string): string[] | null {
  const row = t.db.get<{ scopes: string }>("SELECT scopes FROM leases WHERE card_id = ?", card);
  return row ? (JSON.parse(row.scopes) as Array<{ glob: string }>).map((s) => s.glob) : null;
}

describe("a running card's lease follows its write scope (FIX-136)", () => {
  /** APP-1 runs (its fang never ends its turn); APP-2 waits on APP-1's migration. */
  async function running() {
    const t = setup({ hang: () => true, respond: () => report("blocked") });
    const project = await addCards(t);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.fake.sessions.length > 0);
    await t.heart.command("app", "eat");
    expect(leaseOf(t, "APP-1")).toEqual(STALE);
    expect(leaseOf(t, "APP-2")).toBeNull();
    return { ...t, project };
  }

  it("narrows with an edit on its issue, and the card that waited starts on the next tick", async () => {
    const t = await running();
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("no card");

    await t.backend.updateCard(t.project, { ...card, writeScope: NARROWED });
    await t.heart.tick();

    expect(leaseOf(t, "APP-1")).toEqual(NARROWED);
    await until(() => leaseOf(t, "APP-2") !== null);
    expect(leaseOf(t, "APP-2")).toEqual([MIGRATION]);
  });

  it("changes with a write through the heart (update_card, widening, refresh)", async () => {
    const t = await running();
    const card = t.heart.cachedCard("app", "APP-1");
    if (!card) throw new Error("no card");

    await t.heart.backend.updateCard(t.project, { ...card, writeScope: NARROWED });
    expect(leaseOf(t, "APP-1")).toEqual(NARROWED);

    await t.heart.widenScope(t.project, { ...card, writeScope: NARROWED }, ["src/b.ts"], "needed");
    expect(leaseOf(t, "APP-1")).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("is repaired at boot for a card whose fang outlived the restart", async () => {
    const turns: Array<Channel<AgentEvent>> = [];
    const runtime: RuntimeAdapter = {
      id: "fake",
      status: async () => ({ installed: true, version: "gated", detail: "test double" }),
      start(): AgentSession {
        const events = new Channel<AgentEvent>();
        turns.push(events);
        events.push({ type: "session", runtimeSessionId: `gated-${turns.length}` });
        return { events, send: () => {}, interrupt: async () => {}, close: () => events.close() };
      },
    };
    const host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
    const connect = () =>
      new SupervisedSessions(async () => {
        const { host: end, client } = memoryLink();
        host.connect(end);
        return new SupervisorClient(client);
      });
    const t = setup({}, undefined, { supervisor: connect() });
    await addCards(t);
    await t.heart.command("app", "bite", "APP-1");
    await until(() => turns.length > 0);

    t.heart.stop();
    t.heart.sessions.detach();
    // The cache has the card's scope without the migration; the lease was left with it.
    const stale = t.db.get<{ json: string }>("SELECT json FROM cards WHERE id = 'APP-1'");
    if (!stale) throw new Error("no cached card");
    const narrowed = { ...(JSON.parse(stale.json) as Card), writeScope: NARROWED };
    t.db.run("UPDATE cards SET json = ? WHERE id = 'APP-1'", JSON.stringify(narrowed));
    await t.backend.updateCard(t.heart.projects.get("app"), narrowed);
    expect(leaseOf(t, "APP-1")).toEqual(STALE);
    // GitHub cannot be listed at this boot: the repair needs only the cache.
    t.backend.listCards = async () => {
      throw new Error("GitHub is down");
    };
    const next = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs: [],
      supervisor: connect(),
      drainTurnMs: 60_000,
    });
    replaceHeart(next);
    await next.recover();

    expect(leaseOf(t, "APP-1")).toEqual(NARROWED);
  });
});
