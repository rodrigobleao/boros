import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, report, setup, stopHeart } from "../../test/heart-setup";
import { MemoryIncidentIssues } from "../incidents";
import { HEART_PROBLEM } from "./problems";

afterEach(stopHeart);

const MINUTE = 60_000;

/** A heart on a clock the test moves, with boros's own project and incident issues in memory. */
function incidentHeart() {
  let clock = new Date("2026-12-11T10:00:00.000Z");
  const t = setup(
    { respond: (opts) => (opts.level === "investigator" ? approve : report("done", { lessons: [] })) },
    undefined,
    { now: () => clock },
  );
  t.heart.projects.upsert({
    slug: "boros",
    name: "boros",
    repos: [{ name: "boros", path: t.paths.repo, github: "me/boros" }],
  });
  // The issue becoming a card is what GitHub then lists: the backend holds the card on that same issue.
  const issues = new MemoryIncidentIssues((issue, card) => {
    t.backend.cards.set(`${card.project}/${card.id}`, {
      ...card,
      issue: { number: issue.number, url: issue.url },
    });
  });
  t.heart.incidentIssues = () => issues;
  const created: string[] = [];
  const create = t.backend.createCard.bind(t.backend);
  t.backend.createCard = async (...args: Parameters<typeof create>) => {
    created.push(args[1].id);
    return create(...args);
  };
  return {
    t,
    issues,
    created,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
    problems: () => t.heart.notifier.list().filter((n) => n.event === "heart.problem"),
  };
}

/** A failure of the heart in one of boros's source files, so it is filed as a FIX card for that file. */
function failure(repo: string, n = 1): Error {
  const e = new Error(`write of card APP-${n} failed`);
  e.stack = `Error: write failed\n    at Outbox.send (${join(repo, "apps/heart/src/github/outbox.ts")}:10:5)`;
  return e;
}

describe("heart problems as incidents (HEART-158)", () => {
  it("files every heart problem through the incidents service: one incident per cause, with its count", async () => {
    const h = incidentHeart();
    for (const n of [1, 2, 3])
      await h.t.heart.reportProblem(new Error(`write of card APP-${n} failed`), "outbox");
    h.t.heart.notify("heart.problem", "Could not comment on APP-1", "GitHub refused");
    const open = h.t.heart.incidents.open().filter((i) => i.detector === HEART_PROBLEM);
    expect(open.map((i) => [i.summary.split(":")[0], i.count])).toEqual([
      ["Problem in outbox", 3],
      ["Could not comment on APP-1", 1],
    ]);
  });

  it("sends two notifications for a burst of 68 occurrences: when it opens and when it resolves", async () => {
    const h = incidentHeart();
    for (let n = 0; n < 68; n++) {
      await h.t.heart.reportProblem(new Error(`write of card APP-${n} failed`), "outbox");
      h.advance(1_000);
    }
    expect(h.problems()).toHaveLength(1);
    expect(h.t.heart.incidents.open()[0]?.count).toBe(68);
    h.advance(31 * MINUTE);
    await h.t.heart.tick();
    const titles = h.problems().map((n) => n.title);
    expect(titles.sort()).toEqual(["Problem in outbox", "Problem in outbox: resolved"]);
    expect(h.problems().every((n) => n.pushed === 0)).toBe(true);
  });

  it("makes the incident's issue the FIX card instead of opening a second issue", async () => {
    const h = incidentHeart();
    await h.t.heart.reportProblem(failure(h.t.paths.repo), "outbox");
    await h.t.heart.reportProblem(failure(h.t.paths.repo, 2), "outbox");
    await h.t.heart.idle();
    expect(h.issues.issues).toHaveLength(1);
    expect(h.issues.issues[0]?.title).toBe("Heart problem in outbox: write of card APP-1 failed");
    expect(h.created).toEqual([]);
    const fixes = [...h.t.backend.cards.values()].filter(
      (c) => c.project === "boros" && c.id.startsWith("FIX-"),
    );
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toMatchObject({
      issue: { number: h.issues.issues[0]?.number },
      writeScope: ["apps/heart/src/github/outbox.ts"],
    });
  });
});
