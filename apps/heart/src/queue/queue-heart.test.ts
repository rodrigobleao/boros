import { join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, createCards, git, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import type { CardsBackend } from "../core/backend";
import { QUEUE_BRANCH } from "./combined";

afterEach(stopHeart);

/** A card writing only its own file: cards never wait for each other's write scope. */
const own = (id: string, extra: Record<string, unknown> = {}) =>
  newCard(id, { writeScope: [`src/${id}.ts`], ...extra });

/**
 * A heart whose head plans `cards`, each fang writing `src/<card>.ts`, on a repository with a real remote (cards push
 * their branches and the queue pushes its combined commits there).
 */
function withRemote(cards: unknown[], combinedCi = false) {
  const t = setup(
    {
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return report("done", { lessons: [] });
      },
      writes: (opts) => ({ [`src/${opts.cwd.split("/").at(-1)}.ts`]: "x\n" }),
    },
    undefined,
    { combinedCi },
  );
  const remote = join(t.root, "origin.git");
  git(t.root, "init", "-q", "--bare", "-b", "main", remote);
  git(t.code, "remote", "add", "origin", remote);
  git(t.code, "push", "-q", "origin", "main");
  const status = (id: string) => t.backend.cards.get(`app/${id}`)?.status;
  const project = () => t.heart.projects.list()[0] as Project;
  const card = (id: string) => t.backend.cards.get(`app/${id}`) as Card;
  const files = (ref: string) => git(remote, "ls-tree", "-r", "--name-only", ref).split("\n");
  return { ...t, remote, status, project, card, files };
}

describe("the merge queue in the heart (FIX-57)", () => {
  it("rebases a card off the queued card it started from when that card leaves the queue without merging", async () => {
    const t = withRemote([own("APP-1"), own("APP-2", { dependsOn: ["APP-1"] })]);
    // APP-1's own CI runs until the test cancels it: it holds its place in the queue meanwhile.
    let release = false;
    const checks: CardsBackend["checks"] = async (_p, c) =>
      c.id === "APP-1" && !release ? "pending" : "success";
    Object.assign(t.backend, { checks });
    t.settings.update({ scheduler: { maxAgents: 2 } });
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    await until(() => t.heart.queue.isQueued("app", "APP-1"), 150_000);
    await t.heart.tick();
    // APP-2 started from APP-1's branch, so it holds APP-1's work under its own.
    await until(() => t.heart.queue.isQueued("app", "APP-2"), 150_000);
    const branch = (id: string) => t.backend.prs.find((p) => p.card === id)?.branch ?? "";
    expect(t.files(branch("APP-2"))).toContain("src/APP-1.ts");

    await t.heart.cancelCard(t.project(), t.card("APP-1"), "not needed any more");
    release = true;
    await t.heart.idle();

    expect([t.status("APP-1"), t.status("APP-2")]).toEqual(["cancelled", "done"]);
    // Its branch left APP-1's commits behind: only its own work merged.
    const files = t.files(branch("APP-2"));
    expect(files).toContain("src/APP-2.ts");
    expect(files).not.toContain("src/APP-1.ts");
    expect(
      t.backend.comments.some((c) => c.card === "APP-2" && c.body.startsWith("### Rebased off APP-1")),
    ).toBe(true);
  }, 180_000);

  it("drops a queued card from the queue when its card ends outside a run, and keeps one awaiting approval", async () => {
    const t = withRemote([own("APP-1"), own("APP-2"), own("APP-3")]);
    await createCards(t.heart, []);
    const entry = (card: string) => ({
      project: "app",
      card,
      title: card,
      repo: "app",
      risk: "low" as const,
      critical: false,
      dependsOn: [],
      files: [`src/${card}.ts`],
      diffSize: 1,
      pr: { number: 1, url: "memory://pr/1" },
    });
    for (const id of ["APP-1", "APP-2", "APP-3"]) t.heart.queue.join(entry(id));
    // Nothing runs them: a restart set one back to Ready with no resume, another was blocked meanwhile.
    await t.heart.setCardStatus(t.project(), t.card("APP-1"), "ready");
    await t.heart.setCardStatus(t.project(), t.card("APP-2"), "blocked");
    await t.heart.setCardStatus(t.project(), t.card("APP-3"), "awaiting_approval");
    await t.heart.tick();

    expect(t.heart.queue.view("app").queue.map((e) => e.card)).toEqual(["APP-3"]);
    const removed = t.heart.queue.view("app").removed;
    expect(removed.find((r) => r.card === "APP-1")?.reason).toBe(
      "its run stopped before its merge; it joins again when it runs",
    );
    expect(removed.find((r) => r.card === "APP-2")?.reason).toBe("its card is blocked");
  });

  it("drops a card that is not running from the queue when it is cancelled", async () => {
    const t = withRemote([own("APP-1")]);
    await createCards(t.heart, []);
    t.heart.queue.join({
      project: "app",
      card: "APP-1",
      title: "APP-1",
      repo: "app",
      risk: "low",
      critical: false,
      dependsOn: [],
      files: ["src/APP-1.ts"],
      diffSize: 1,
      pr: { number: 1, url: "memory://pr/1" },
    });
    await t.heart.cancelCard(t.project(), t.card("APP-1"), "not needed any more");
    expect(t.heart.queue.isQueued("app", "APP-1")).toBe(false);
    expect(t.heart.queue.view("app").removed[0]?.reason).toBe("cancelled: not needed any more");
  });

  it("drops the culprit of a red combined CI back to its card, blocked with the failing check, and merges the rest on the tree CI passed on", async () => {
    const t = withRemote([own("APP-1"), own("APP-2")], true);
    // A card's own CI never finishes: a card merges only on the combined CI the queue ran.
    t.backend.checks = async () => "pending";
    // CI on the queue's commits fails whenever the file of `culprit` is in them.
    let culprit = "";
    t.backend.refCheck = (_repo, ref) =>
      ref === "main" || ref.startsWith("origin/") || !culprit
        ? "success"
        : t.files(ref).includes(`src/${culprit}.ts`)
          ? "failure"
          : "success";
    t.backend.refFailedJobLogs = [{ job: "test", steps: [], log: "expected 1 to be 2" }];
    t.settings.update({ scheduler: { maxAgents: 2 } });
    // The merge lock is busy until both cards reach the queue, so they are tested together.
    let open = (): void => {};
    const busy = t.heart.mergeLock(() => new Promise<void>((r) => (open = r)));
    await createCards(t.heart, []);
    await t.heart.command("app", "eat");
    const both = () => t.heart.queue.isQueued("app", "APP-1") && t.heart.queue.isQueued("app", "APP-2");
    await until(both, 150_000);
    expect(both()).toBe(true);
    // The card that joined second is the culprit: the one ahead of it is found green and merges on that test.
    const [ahead, last] = t.heart.queue.view("app").queue.map((e) => e.card);
    culprit = last ?? "";
    const good = ahead ?? "";
    // Eating stops: the blocked culprit must stay blocked, not start again on its own never-ending CI.
    await t.heart.command("app", "bask");
    open();
    await busy;
    await t.heart.idle();

    expect(t.status(good)).toBe("done");
    expect(t.status(culprit)).toBe("blocked");
    expect(t.backend.prs.find((p) => p.card === good)?.merged).toBe(true);
    expect(t.backend.prs.find((p) => p.card === culprit)?.merged).toBe(false);
    const blocked = t.backend.comments.filter((c) => c.card === culprit).at(-1)?.body ?? "";
    expect(blocked).toContain("CI failed in the merge queue: test failed");
    const removal = t.heart.queue.view("app").removed.find((r) => r.card === culprit);
    expect(removal).toMatchObject({ outcome: "culprit" });
    expect(removal?.reason).toContain("test");
    // The last commit tested on the queue's branch is the good card alone, found green while looking for the culprit.
    expect(t.files(QUEUE_BRANCH)).toContain(`src/${good}.ts`);
    expect(t.files(QUEUE_BRANCH)).not.toContain(`src/${culprit}.ts`);
  }, 180_000);
});
