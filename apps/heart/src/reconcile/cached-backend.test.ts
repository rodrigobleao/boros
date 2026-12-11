import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { RefusedWriteError } from "../connectivity/connectivity";
import { MemoryBackend } from "../core/backend";
import { CachedBackend, mergeCard, type QueuedWrite, type WriteOutbox } from "./cached-backend";

const project: Project = { slug: "app", name: "App", repos: [{ name: "web", path: "/x", github: "me/app" }] };

const card: Card = {
  id: "APP-1",
  title: "Card APP-1",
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
};

function setup() {
  const inner = new MemoryBackend();
  const heard: string[] = [];
  const backend = new CachedBackend(inner, {
    card: (_p, c) => heard.push(`card ${c.id} ${c.issue ? "with issue" : "without issue"}`),
    status: (_p, c, s) => heard.push(`status ${c.id} ${s}`),
    changed: (p) => heard.push(`changed ${p.slug}`),
    checked: (_p, c, s) => heard.push(`checked ${c.id} ${s}`),
  });
  return { inner, backend, heard };
}

describe("CachedBackend", () => {
  it("puts a created card, with its issue, in the cache and asks for a reconcile", async () => {
    const t = setup();
    await t.backend.createCard(project, card);
    expect(t.heard).toEqual(["card APP-1 with issue", "changed app"]);
  });

  it("puts a status change and a rewrite in the cache once GitHub took them", async () => {
    const t = setup();
    await t.inner.createCard(project, card);
    await t.backend.setStatus(project, card, "in_progress");
    await t.backend.updateCard(project, { ...card, title: "New" });
    expect(t.heard).toEqual([
      "status APP-1 in_progress",
      "changed app",
      "card APP-1 without issue",
      "changed app",
    ]);
  });

  it("leaves the cache alone when GitHub refused the write", async () => {
    const t = setup();
    await expect(t.backend.updateCard(project, card)).rejects.toThrow("no card APP-1");
    expect(t.heard).toEqual([]);
  });

  it("asks for a reconcile after a merge and after closing pull requests", async () => {
    const t = setup();
    const pr = await t.backend.openPullRequest(project, card, "feat/APP-1-x", "main", "t", "b");
    await t.backend.merge(project, card, pr.number, "t");
    await t.backend.openPullRequest(project, card, "feat/APP-1-y", "main", "t", "b");
    await t.backend.closePullRequests(project, card, "closing");
    expect(t.heard).toEqual(["changed app", "changed app"]);
  });

  it("tells a finished CI result, never a pending one", async () => {
    const t = setup();
    t.inner.checkStates = ["pending", "success"];
    await t.backend.checks(project, card, "feat/APP-1-x");
    await t.backend.checks(project, card, "feat/APP-1-x");
    expect(t.heard).toEqual(["checked APP-1 success"]);
  });

  it("passes each CI job, its log and a rerun of failed jobs through to its backend", async () => {
    const t = setup();
    const run = { id: 7, name: "test", sha: "abc", conclusion: "failure" };
    t.inner.jobRuns = [[run]];
    t.inner.logs.set(7, "FAIL x");
    expect(await t.backend.checkRuns(project, card, "feat/APP-1-x")).toEqual([run]);
    expect(await t.backend.checkLog(project, card, 7)).toBe("FAIL x");
    await t.backend.rerunCheckRuns(project, card, [7]);
    expect(t.inner.rerunRuns).toEqual([7]);
    expect(t.heard).toEqual([]);
  });

  it("offers conditional requests only when its backend has them", () => {
    expect(setup().backend.changes).toBeUndefined();
  });

  describe("a card edited on GitHub behind the cache (FIX-177)", () => {
    const edit = (t: ReturnType<typeof setup>, changes: Partial<Card>) => {
      const current = t.inner.cards.get("app/APP-1") as Card;
      t.inner.cards.set("app/APP-1", { ...current, ...changes });
    };

    /** From here on a run holds every card. */
    const hold = (t: ReturnType<typeof setup>) => {
      const versions = new Map<string, Card[]>([["APP-1", [t.inner.cards.get("app/APP-1") as Card]]]);
      t.backend.keepVersions({
        get: (_p, id) => versions.get(id) ?? [],
        set: (_p, id, kept) => void versions.set(id, kept),
        delete: (_p, id) => void versions.delete(id),
        held: () => true,
      });
    };

    it("keeps the edit under the heart's own change, and brings the writer's copy up to date", async () => {
      const t = setup();
      const created = await t.backend.createCard(project, card);
      edit(t, { writeScope: ["src/**", "docs/**"], title: "Edited" });
      const mine = { ...created, status: "review" as const, writeScope: ["src/**", "lib/a.ts"] };
      await t.backend.updateCard(project, mine);
      const written = {
        status: "review",
        title: "Edited",
        writeScope: ["src/**", "docs/**", "lib/a.ts"],
      };
      expect(t.inner.cards.get("app/APP-1")).toMatchObject(written);
      expect(mine).toMatchObject(written);
    });

    it("keeps the edit under a write made from a copy older than the last listing of a running card", async () => {
      const t = setup();
      const created = await t.backend.createCard(project, card);
      hold(t);
      edit(t, { writeScope: ["docs/**"] });
      t.backend.seen(project, t.inner.cards.get("app/APP-1") as Card);
      await t.backend.updateCard(project, { ...created, writeScope: ["src/**", "lib/a.ts"] });
      expect(t.inner.cards.get("app/APP-1")?.writeScope).toEqual(["docs/**", "lib/a.ts"]);
    });

    it("keeps an edit made after the listing the writer's copy came from", async () => {
      const t = setup();
      await t.backend.createCard(project, card);
      hold(t);
      const list = () => {
        const listed = t.inner.cards.get("app/APP-1") as Card;
        t.backend.seen(project, listed);
        return listed;
      };
      edit(t, { title: "First", writeScope: ["src/**", "docs/**"] });
      const copy = list();
      edit(t, { title: "Second", writeScope: ["src/**"] });
      list();
      await t.backend.updateCard(project, { ...copy, writeScope: [...copy.writeScope, "lib/a.ts"] });
      expect(t.inner.cards.get("app/APP-1")).toMatchObject({
        title: "Second",
        writeScope: ["src/**", "lib/a.ts"],
      });
    });

    it("lets a write undo an edit listed for a card nothing runs", async () => {
      const t = setup();
      const created = await t.backend.createCard(project, card);
      edit(t, { title: "Edited" });
      t.backend.seen(project, t.inner.cards.get("app/APP-1") as Card);
      await t.backend.updateCard(project, created);
      expect(t.inner.cards.get("app/APP-1")?.title).toBe("Card APP-1");
    });

    it("moves a status with the card as last listed, not the writer's older copy", async () => {
      const t = setup();
      const created = await t.backend.createCard(project, card);
      t.backend.seen(project, { ...created, risk: "high" });
      const sent: Card[] = [];
      const real = t.inner.setStatus.bind(t.inner);
      t.inner.setStatus = async (p, c, s) => {
        sent.push(c);
        await real(p, c, s);
      };
      await t.backend.setStatus(project, created, "in_progress");
      expect(sent[0]?.risk).toBe("high");
    });
  });

  describe("while offline (FIX-77)", () => {
    const down = () =>
      Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });

    function offline() {
      const inner = new MemoryBackend();
      const queue: QueuedWrite[] = [];
      let isOffline = false;
      let cut = false;
      const heard: string[] = [];
      const outbox: WriteOutbox = {
        holdsWrites: () => isOffline || queue.length > 0,
        failed: async (e) => {
          if (!(e instanceof Error) || !e.message.includes("ENOTFOUND")) return "other";
          isOffline = true;
          return "offline";
        },
        enqueue: (w) => queue.push(w),
      };
      const backend = new CachedBackend(
        inner,
        {
          card: (_p, c) => heard.push(`card ${c.id}`),
          status: (_p, c, s) => heard.push(`status ${c.id} ${s}`),
          changed: () => {},
          checked: () => {},
        },
        outbox,
      );
      for (const name of ["setStatus", "updateCard", "comment"] as const) {
        const real = inner[name].bind(inner) as (...a: unknown[]) => Promise<void>;
        Object.assign(inner, {
          [name]: async (...a: unknown[]) => {
            if (cut) throw down();
            return real(...a);
          },
        });
      }
      return {
        inner,
        backend,
        queue,
        heard,
        cut: (v: boolean) => {
          cut = v;
        },
        online: () => {
          isOffline = false;
        },
      };
    }

    it("queues writes in order, takes them in the cache at once, and applies them in order once online", async () => {
      const t = offline();
      await t.inner.createCard(project, card);
      t.cut(true);
      await t.backend.setStatus(project, card, "in_progress");
      await t.backend.comment(project, card, "first");
      await t.backend.updateCard(project, { ...card, status: "in_progress", title: "New" });
      expect(t.queue.map((w) => w.kind)).toEqual(["setStatus", "comment", "updateCard"]);
      expect(t.heard).toEqual(["status APP-1 in_progress", "card APP-1"]);
      expect(t.inner.cards.get("app/APP-1")?.status).toBe("ready");

      t.cut(false);
      t.online();
      for (const w of t.queue.splice(0)) await t.backend.apply(project, w);
      expect(t.inner.cards.get("app/APP-1")?.status).toBe("in_progress");
      expect(t.inner.cards.get("app/APP-1")?.title).toBe("New");
      expect(t.inner.comments.map((c) => c.body)).toEqual(["first"]);
    });

    it("merges a queued rewrite with what GitHub holds when it is applied (FIX-177)", async () => {
      const t = offline();
      const created = await t.backend.createCard(project, card);
      t.cut(true);
      await t.backend.updateCard(project, { ...created, writeScope: ["src/**", "a.ts"] });
      await t.backend.updateCard(project, { ...created, writeScope: ["src/**", "a.ts", "b.ts"] });
      t.inner.cards.set("app/APP-1", { ...created, title: "Edited", writeScope: ["docs/**"] });
      t.cut(false);
      t.online();
      for (const w of t.queue.splice(0)) await t.backend.apply(project, w);
      expect(t.inner.cards.get("app/APP-1")).toMatchObject({
        title: "Edited",
        writeScope: ["docs/**", "a.ts", "b.ts"],
      });
    });

    it("throws a write that fails for another reason", async () => {
      const t = offline();
      await expect(t.backend.updateCard(project, card)).rejects.toThrow("no card APP-1");
      expect(t.queue).toEqual([]);
    });
  });
});

describe("applying a queued write GitHub refuses (FIX-224)", () => {
  const refuse = (inner: MemoryBackend, status: number, message: string) => {
    inner.comment = async () => {
      throw Object.assign(new Error(message), { status });
    };
  };

  it("names a permanent refusal by the write's kind, card and content", async () => {
    const t = setup();
    refuse(t.inner, 422, "Validation Failed");
    const error = await t.backend
      .apply(project, { kind: "comment", project: "app", card, body: "the note" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RefusedWriteError);
    expect((error as Error).message).toContain("comment of app/APP-1");
    expect((error as Error).message).toContain("the note");
    expect((error as Error).message).toContain("Validation Failed");
  });

  it("lets a refusal that passes through unchanged, so the write stays queued", async () => {
    const t = setup();
    refuse(t.inner, 429, "Too Many Requests");
    const error = await t.backend
      .apply(project, { kind: "comment", project: "app", card, body: "the note" })
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(RefusedWriteError);
    expect((error as Error).message).toBe("Too Many Requests");
  });
});

describe("mergeCard", () => {
  const base: Card = { ...card, description: "d", writeScope: ["a", "b"] };

  it("takes the side that changed a field", () => {
    const merged = mergeCard(base, { ...base, status: "review" }, { ...base, title: "Theirs" });
    expect(merged).toEqual({ ...base, status: "review", title: "Theirs" });
  });

  it("takes ours when both sides changed the same single value", () => {
    expect(mergeCard(base, { ...base, title: "Ours" }, { ...base, title: "Theirs" }).title).toBe("Ours");
  });

  it("applies both sides' additions and removals when both changed a write scope", () => {
    const ours = { ...base, writeScope: ["a", "b", "ours"] };
    const theirs = { ...base, writeScope: ["b", "theirs"] };
    expect(mergeCard(base, ours, theirs).writeScope).toEqual(["b", "theirs", "ours"]);
  });

  it("drops a field either side removed", () => {
    const { description: _, ...bare } = base;
    expect(mergeCard(base, bare, base)).not.toHaveProperty("description");
    expect(mergeCard(base, base, bare)).not.toHaveProperty("description");
    expect(mergeCard(base, { ...base, description: undefined }, base)).not.toHaveProperty("description");
  });
});
