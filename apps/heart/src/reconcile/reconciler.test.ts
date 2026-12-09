import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { type CardChanges, MemoryBackend } from "../core/backend";
import { Reconciler } from "./reconciler";

const project: Project = { slug: "app", name: "App", repos: [{ name: "web", path: "/x", github: "me/app" }] };

const card = (id: string): Card => ({
  id,
  title: `Card ${id}`,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  references: [],
  writeScope: ["src/**"],
  tokenBudget: 1000,
  acceptance: ["works"],
  createdAt: "2026-12-01T00:00:00Z",
});

/** A backend that counts listings and answers conditional requests like GitHub: 304 while the ETag matches. */
class ConditionalBackend extends MemoryBackend {
  listed = 0;
  sent: Array<Record<string, string>> = [];
  etag = '"v1"';
  pollSeconds: number | null = null;
  fail: Error | null = null;

  override async listCards(p: Project): Promise<Card[]> {
    if (this.fail) throw this.fail;
    this.listed += 1;
    return super.listCards(p);
  }

  async changes(_p: Project, etags: Record<string, string>): Promise<CardChanges> {
    if (this.fail) throw this.fail;
    this.sent.push(etags);
    return {
      changed: etags["me/app"] !== this.etag,
      etags: { "me/app": this.etag },
      pollSeconds: this.pollSeconds,
    };
  }
}

function setup(intervalSeconds = 60, paused?: () => boolean) {
  const backend = new ConditionalBackend();
  let now = new Date("2026-12-08T10:00:00Z").getTime();
  const cache: { cards: string[]; replaced: number } = { cards: [], replaced: 0 };
  const problems: string[] = [];
  const reconciler = new Reconciler({
    backend,
    intervalSeconds: () => intervalSeconds,
    replace: (_p, cards) => {
      cache.cards = cards.map((c) => c.id);
      cache.replaced += 1;
    },
    problem: (e, where) => problems.push(`${where}: ${e instanceof Error ? e.message : String(e)}`),
    now: () => new Date(now),
    paused,
  });
  return {
    backend,
    reconciler,
    cache,
    problems,
    advance: (seconds: number) => {
      now += seconds * 1000;
    },
  };
}

describe("Reconciler", () => {
  it("lists a project once per interval, however often it is read", async () => {
    const t = setup();
    await t.backend.createCard(project, card("APP-1"));
    for (let i = 0; i < 10; i++) {
      await t.reconciler.refresh(project);
      t.advance(5);
    }
    expect(t.backend.listed).toBe(1);
    expect(t.cache.cards).toEqual(["APP-1"]);
    t.advance(15);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(1);
    expect(t.backend.sent.at(-1)).toEqual({ "me/app": '"v1"' });
  });

  it("replaces the cache with GitHub's list: a card gone from GitHub leaves it", async () => {
    const t = setup();
    await t.backend.createCard(project, card("APP-1"));
    await t.backend.createCard(project, card("APP-2"));
    await t.reconciler.refresh(project);
    t.backend.cards.delete("app/APP-1");
    t.backend.etag = '"v2"';
    t.advance(60);
    await t.reconciler.refresh(project);
    expect(t.cache.cards).toEqual(["APP-2"]);
  });

  it("sends the stored ETag and keeps the cache without listing on a 304", async () => {
    const t = setup();
    await t.backend.createCard(project, card("APP-1"));
    await t.reconciler.refresh(project);
    t.advance(60);
    await t.reconciler.refresh(project);
    expect(t.backend.sent.at(-1)).toEqual({ "me/app": '"v1"' });
    expect(t.backend.listed).toBe(1);
    expect(t.cache.replaced).toBe(1);
  });

  it("lists again when the ETag changed", async () => {
    const t = setup();
    await t.reconciler.refresh(project);
    t.backend.etag = '"v2"';
    t.advance(60);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(2);
  });

  it("waits GitHub's x-poll-interval when it is longer than the interval", async () => {
    const t = setup();
    t.backend.pollSeconds = 120;
    await t.reconciler.refresh(project);
    t.backend.etag = '"v2"';
    t.advance(90);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(1);
    t.advance(30);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(2);
  });

  it("keeps the interval when GitHub's x-poll-interval is shorter", async () => {
    const t = setup();
    t.backend.pollSeconds = 10;
    await t.reconciler.refresh(project);
    t.backend.etag = '"v2"';
    t.advance(30);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(1);
  });

  it("reconciles at the next read after boros changed a card, whatever the interval", async () => {
    const t = setup();
    await t.reconciler.refresh(project);
    t.backend.etag = '"v2"';
    t.reconciler.touched("app");
    expect(t.reconciler.due("app")).toBe(true);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(2);
    expect(t.reconciler.due("app")).toBe(false);
  });

  it("drops a listing that started before boros changed a card, and lists again", async () => {
    const t = setup();
    const list = t.backend.listCards.bind(t.backend);
    let once = true;
    t.backend.listCards = async (p) => {
      const cards = await list(p);
      if (once) {
        once = false;
        t.reconciler.touched("app");
      }
      return cards;
    };
    await t.reconciler.refresh(project);
    expect(t.cache.replaced).toBe(0);
    await t.reconciler.refresh(project);
    expect(t.cache.replaced).toBe(1);
  });

  it("keeps the cache when a reconcile fails, reports it with context and retries the next interval", async () => {
    const t = setup();
    await t.backend.createCard(project, card("APP-1"));
    await t.reconciler.refresh(project);
    t.backend.fail = new Error("GitHub is down");
    t.advance(60);
    await t.reconciler.refresh(project);
    await t.reconciler.refresh(project);
    expect(t.cache.cards).toEqual(["APP-1"]);
    expect(t.problems).toEqual(["card reconcile of app: GitHub is down"]);
    t.backend.fail = null;
    t.backend.etag = '"v2"';
    t.advance(60);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(2);
  });

  it("shares one reconcile between reads that overlap", async () => {
    const t = setup();
    await Promise.all([t.reconciler.refresh(project), t.reconciler.refresh(project)]);
    expect(t.backend.listed).toBe(1);
  });

  it("lists every time without conditional requests when the interval is 0", async () => {
    const t = setup(0);
    await t.reconciler.refresh(project);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(2);
  });

  it("lists in full now and then, since GitHub's ETag misses board changes", async () => {
    const t = setup();
    await t.reconciler.refresh(project);
    for (let i = 0; i < 10; i++) {
      t.advance(60);
      await t.reconciler.refresh(project);
    }
    expect(t.backend.listed).toBe(2);
  });

  it("asks GitHub nothing while boros is offline or writes wait in its outbox, and reconciles after", async () => {
    let offline = true;
    const t = setup(60, () => offline);
    await t.backend.createCard(project, card("APP-1"));
    await t.reconciler.refresh(project);
    t.advance(120);
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(0);
    expect(t.problems).toEqual([]);
    offline = false;
    await t.reconciler.refresh(project);
    expect(t.backend.listed).toBe(1);
  });
});
