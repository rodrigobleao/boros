import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart } from "../../test/heart-setup";

afterEach(stopHeart);

const DAY = 24 * 60 * 60_000;
const TEST = "tests/test_api.py::test_login";
const FIX_ASK = "CI failed on the pull request at commit";
const run = (id: number, name: string, sha: string, conclusion: string) => ({ id, name, sha, conclusion });

/** A heart on an injected clock whose fangs call every CI failure unrelated to their change. */
function flakyHeart() {
  let now = new Date("2026-12-08T10:00:00.000Z");
  const t = setup(
    {
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        if (text.includes(FIX_ASK)) return report("done", { summary: "the API timed out", unrelated: true });
        return report("done");
      },
      writes: { "src/a.ts": "a\n" },
    },
    undefined,
    { now: () => now },
  );
  const project = t.heart.projects.get("app");
  /** Runs a card whose CI fails in TEST on `sha` and passes when run once more. */
  const flake = async (id: string, sha: string, runIds: [number, number]) => {
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard(id), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    t.backend.checkStates = ["failure", "success", "success"];
    t.backend.jobRuns = [[run(runIds[0], "test", sha, "failure")], [run(runIds[1], "test", sha, "success")]];
    t.backend.logs.set(runIds[0], `FAILED ${TEST} - Timeout`);
    await t.heart.command("app", "bite", id);
    await t.heart.idle();
  };
  const owners = () => [...t.backend.cards.values()].filter((c) => c.title.startsWith("Flaky test:"));
  const quarantineNotes = async () =>
    (await t.heart.digestOf("app")).items.filter((i) => i.kind === "note" && i.title.includes(TEST));
  return {
    ...t,
    flake,
    owners,
    quarantineNotes,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe("quarantined flaky tests over time (FIX-139)", () => {
  it("lists the quarantine in the digest until it expires, then re-enters it with the count on its owner card", async () => {
    const t = flakyHeart();
    await t.flake("APP-1", "a".repeat(40), [1, 2]);
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    const [owner, ...others] = t.owners();
    expect(others).toEqual([]);
    expect(t.heart.runner.ci.isQuarantined("app", "web", TEST, new Date("2026-12-21T10:00:00Z"))).toBe(true);
    const listed = await t.quarantineNotes();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.detail).toContain(owner?.id ?? "");
    expect(listed[0]?.detail).toContain("2026-12-22");

    t.advance(15 * DAY);
    expect(t.heart.runner.ci.isQuarantined("app", "web", TEST, new Date("2026-12-23T10:00:00Z"))).toBe(false);
    expect(await t.quarantineNotes()).toEqual([]);

    await t.flake("APP-2", "b".repeat(40), [3, 4]);
    expect(t.backend.cards.get("app/APP-2")?.status).toBe("done");
    expect(t.owners().map((c) => c.id)).toEqual([owner?.id]);
    const q = t.heart.runner.ci.quarantineOf("app", "web", TEST);
    expect(q).toMatchObject({ owner: owner?.id, entries: 2, failures: 2 });
    expect(q?.expiresAt).toBe("2027-01-06T10:00:00.000Z");
    const back = t.backend.comments.filter(
      (c) => c.card === owner?.id && c.body.includes("back in quarantine"),
    );
    expect(back).toHaveLength(1);
    expect(back[0]?.body).toContain("Flaky failures so far: 2");
    expect(back[0]?.body).toContain("Times quarantined: 2");
    expect(await t.quarantineNotes()).toHaveLength(1);
  });
});
