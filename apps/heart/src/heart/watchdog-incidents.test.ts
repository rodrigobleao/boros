import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approve, report, setup, stopHeart } from "../../test/heart-setup";
import { MemoryIncidentIssues } from "../incidents";
import { isCriticalFix } from "../scheduler/express";
import { useProblemIssues } from "./incidents";
import {
  fileWatchdogIncidents,
  REPAIR_REPORT_WAIT_MS,
  WATCHDOG_INCIDENT,
  watchdogIncidentsDir,
} from "./watchdog-incidents";

afterEach(stopHeart);

/** A heart with boros's own project and incident issues in memory, and the watchdog's incidents folder. */
function watchdogHeart() {
  const clock = new Date("2026-12-12T10:00:00.000Z");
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
  const issues = new MemoryIncidentIssues((issue, card) => {
    t.backend.cards.set(`${card.project}/${card.id}`, {
      ...card,
      issue: { number: issue.number, url: issue.url },
    });
  });
  useProblemIssues(t.heart, () => issues);
  const created: string[] = [];
  const create = t.backend.createCard.bind(t.backend);
  t.backend.createCard = async (...args: Parameters<typeof create>) => {
    created.push(args[1].id);
    return create(...args);
  };
  const dir = watchdogIncidentsDir(t.paths.home);
  const episodes = join(dir, "episodes");
  mkdirSync(episodes, { recursive: true });
  const episode = (id: string, kinds: string[]) =>
    writeFileSync(
      join(episodes, `${id}.json`),
      JSON.stringify({
        version: 1,
        source: "watchdog",
        id,
        at: "2026-12-12T09:00:00.000Z",
        updatedAt: "2026-12-12T09:05:00.000Z",
        kind: kinds[0],
        steps: kinds.map((kind) => ({
          at: "2026-12-12T09:00:00.000Z",
          kind,
          detail: `${kind}: no tick for 6 minutes`,
        })),
        logTail: ["heart.err.log: TypeError: cannot read tick"],
        versions: { heart: "0.4.7", previousHeart: "0.4.6", node: "v26.0.0" },
      }),
    );
  return {
    t,
    clock,
    issues,
    created,
    dir,
    episode,
    /** The files left in the incidents folder and its episodes. */
    left: () => [...readdirSync(episodes), ...readdirSync(dir).filter((f) => f !== "episodes")],
    fixes: () =>
      [...t.backend.cards.values()].filter((c) => c.project === "boros" && c.id.startsWith("FIX-")),
    incidents: () => t.heart.incidents.open().filter((i) => i.detector === WATCHDOG_INCIDENT),
    file: async () => {
      const removed = await fileWatchdogIncidents(t.heart);
      await t.heart.idle();
      return removed;
    },
  };
}

describe("watchdog incidents (HEART-172)", () => {
  it("files each new incident file once as a critical FIX card on the incident's issue once the heart ticks, and removes it", async () => {
    const h = watchdogHeart();
    h.episode("2026-12-12T09-00-00-000Z-graceful-restart", ["graceful-restart", "forced-restart"]);
    writeFileSync(
      join(h.dir, "2026-12-12T08-00-00-000Z-database-restore-failed.json"),
      JSON.stringify({
        at: "2026-12-12T08:00:00.000Z",
        kind: "database-restore-failed",
        detail: "no good backup",
      }),
    );
    await h.t.heart.tick();

    const removed = await h.file();

    expect(removed).toHaveLength(2);
    expect(h.left()).toEqual([]);
    expect(h.incidents().map((i) => [i.severity, i.count])).toEqual([
      ["critical", 1],
      ["critical", 1],
    ]);
    expect(h.issues.issues).toHaveLength(2);
    expect(h.created).toEqual([]);
    const fixes = h.fixes();
    expect(fixes).toHaveLength(2);
    expect(fixes.every(isCriticalFix)).toBe(true);
    expect(fixes.map((c) => c.issue?.number).sort()).toEqual(h.issues.issues.map((i) => i.number).sort());
  });

  it("never yields two issues for one incident, however often its episode's file comes back", async () => {
    const h = watchdogHeart();
    await h.t.heart.tick();
    h.episode("2026-12-12T09-00-00-000Z-crash", ["crash"]);
    await h.file();
    // The watchdog writes the episode again after a later step, then once more with nothing new.
    h.episode("2026-12-12T09-00-00-000Z-crash", ["crash", "rollback"]);
    await h.file();
    h.episode("2026-12-12T09-00-00-000Z-crash", ["crash", "rollback"]);
    await h.file();

    expect(h.incidents().map((i) => i.count)).toEqual([2]);
    expect(h.issues.issues).toHaveLength(1);
    expect(h.fixes()).toHaveLength(1);
    expect(h.left()).toEqual([]);
  });

  it("files nothing before the heart ticked, and leaves the file for later", async () => {
    const h = watchdogHeart();
    h.episode("2026-12-12T09-00-00-000Z-gave-up", ["gave-up"]);

    expect(await h.file()).toEqual([]);

    expect(h.left()).toHaveLength(1);
    expect(h.incidents()).toEqual([]);
  });

  it("keeps the file when its card cannot be filed, and files only the card on the next round", async () => {
    const h = watchdogHeart();
    await h.t.heart.tick();
    h.episode("2026-12-12T09-00-00-000Z-crash", ["crash"]);
    const list = h.t.backend.listCards.bind(h.t.backend);
    let down = true;
    h.t.backend.listCards = async (...args: Parameters<typeof list>) => {
      if (down) throw new Error("GitHub is down");
      return list(...args);
    };
    expect(await h.file()).toEqual([]);
    expect(h.left()).toHaveLength(1);
    down = false;

    expect(await h.file()).toHaveLength(1);

    expect(h.incidents().map((i) => i.count)).toEqual([1]);
    expect(h.issues.issues).toHaveLength(1);
    expect(h.fixes()).toHaveLength(1);
  });

  it("waits for the repair agent's report, then puts it on the FIX card", async () => {
    const h = watchdogHeart();
    await h.t.heart.tick();
    const file = join(h.dir, "2026-12-12T09-30-00-000Z-heart-unhealthy.json");
    const incident = {
      at: "2026-12-12T09:30:00.000Z",
      kind: "heart-unhealthy",
      detail: "still unhealthy 15 minutes after the restart ladder gave up",
    };
    writeFileSync(file, JSON.stringify({ ...incident, repairing: "2026-12-12T09:30:00.000Z" }));

    expect(await h.file()).toEqual([]);
    expect(h.left()).toHaveLength(1);
    expect(h.incidents()).toEqual([]);

    // The agent ended: the watchdog replaced the mark with its report (apps/watchdog/src/restore.ts appendToIncident).
    writeFileSync(
      file,
      JSON.stringify({
        ...incident,
        repair: {
          ending: "exited with code 0",
          branch: "fix/watchdog-repair-2026-12-12T09-30-00",
          commits: 1,
          pullRequest: "https://github.com/me/boros/pull/7",
          problem: null,
          report: "The tick hung on a lock.",
        },
      }),
    );
    expect(await h.file()).toHaveLength(1);

    const [fix] = h.fixes();
    const comment = h.t.backend.comments.find((c) => c.card === fix?.id)?.body ?? "";
    expect(comment).toContain("### The repair agent");
    expect(comment).toContain("fix/watchdog-repair-2026-12-12T09-30-00");
    expect(comment).toContain("https://github.com/me/boros/pull/7");
    expect(comment).toContain("The tick hung on a lock.");
  });

  it("files an incident whose repair report never came once the wait is over", async () => {
    const h = watchdogHeart();
    await h.t.heart.tick();
    writeFileSync(
      join(h.dir, "2026-12-12T09-30-00-000Z-heart-unhealthy.json"),
      JSON.stringify({
        at: "2026-12-12T09:30:00.000Z",
        kind: "heart-unhealthy",
        detail: "still unhealthy",
        repairing: new Date(h.clock.getTime() - REPAIR_REPORT_WAIT_MS).toISOString(),
      }),
    );

    expect(await h.file()).toHaveLength(1);
    expect(h.fixes()).toHaveLength(1);
  });

  it("sets aside a file that is no incident", async () => {
    const h = watchdogHeart();
    await h.t.heart.tick();
    writeFileSync(join(h.dir, "broken.json"), "{");

    await h.file();

    expect(h.left()).toEqual(["broken.json.invalid"]);
    expect(h.incidents()).toEqual([]);
  });
});
