import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { git } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { type CardsBackend, MemoryBackend } from "../core/backend";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import {
  freshLessons,
  LESSONS_CONSOLIDATE_AFTER,
  LESSONS_FILE,
  LessonStore,
  LessonsService,
  onlyHeartLessons,
  splitLessons,
} from "./lessons";

const HOUR = 60 * 60_000;

/** A store on an empty database, with a clock the test moves. */
function store() {
  let now = Date.parse("2026-12-08T00:00:00Z");
  const lessons = new LessonStore(new Db(":memory:"), () => new Date(now));
  const learn = (n: number, from = 0) =>
    lessons.add(
      "app",
      "web",
      "APP-1",
      Array.from({ length: n }, (_, i) => `lesson ${from + i}`),
    );
  const texts = () => lessons.pending("app", "web").map((l) => l.text);
  const later = (hours: number) => {
    now += hours * HOUR;
  };
  return { lessons, learn, texts, later };
}

const DUE = [{ project: "app", repo: "web" }];

describe("deduplication of lessons", () => {
  it("keeps a lesson once, whatever its case, spacing and final period", () => {
    const s = store();
    s.lessons.add("app", "web", "APP-1", ["Run the db first."]);
    s.lessons.add("app", "web", "APP-2", ["run  the DB\nfirst", "  "]);
    expect(s.texts()).toEqual(["Run the db first."]);
  });

  it("keeps the same lesson for each repository that learned it", () => {
    const s = store();
    s.lessons.add("app", "web", "APP-1", ["same"]);
    s.lessons.add("app", "api", "APP-2", ["same"]);
    expect(s.lessons.pending("app", "api").map((l) => l.card)).toEqual(["APP-2"]);
  });

  it("leaves out lessons the file already holds, from whichever card", () => {
    const content = "# Lessons learned\n\n- Run the db first (APP-9)\n";
    const fresh = freshLessons(content, [
      { text: "run the db first.", card: "APP-1" },
      { text: "run the formatter", card: "APP-1" },
    ]);
    expect(fresh).toEqual([{ text: "run the formatter", card: "APP-1" }]);
  });
});

describe("when the lessons pull request is due", () => {
  it("waits while fewer than 10 lessons are less than a day old", () => {
    const s = store();
    s.learn(9);
    s.later(23);
    expect(s.lessons.due()).toEqual([]);
  });

  it("is due at once when 10 lessons wait", () => {
    const s = store();
    s.learn(10);
    expect(s.lessons.due()).toEqual(DUE);
  });

  it("is due a day after the oldest lesson", () => {
    const s = store();
    s.learn(1);
    s.later(24);
    expect(s.lessons.due()).toEqual(DUE);
  });

  it("is not made again within a day of the last one for a single new lesson", () => {
    const s = store();
    s.learn(1);
    s.later(24);
    s.lessons.published("app", "web", s.lessons.pending("app", "web"));
    s.learn(1, 1);
    s.later(23);
    expect(s.lessons.due()).toEqual([]);
  });

  it("waits a day after a failed one, however many lessons wait", () => {
    const s = store();
    s.learn(12);
    s.lessons.failed("app", "web");
    s.later(23);
    expect(s.lessons.due()).toEqual([]);
    s.later(1);
    expect(s.lessons.due()).toEqual(DUE);
  });

  it("drops a lesson refused three times", () => {
    const s = store();
    s.learn(1);
    const refuse = () => s.lessons.rejected("app", "web", s.lessons.pending("app", "web"));
    expect(refuse()).toEqual([]);
    expect(refuse()).toEqual([]);
    expect(refuse().map((l) => l.text)).toEqual(["lesson 0"]);
    expect(s.texts()).toEqual([]);
  });
});

const diff = (...lines: string[]) =>
  [
    "diff --git a/.claude/rules/lessons.md b/.claude/rules/lessons.md",
    "--- a/.claude/rules/lessons.md",
    "+++ b/.claude/rules/lessons.md",
    "@@ -3,0 +4,2 @@",
    ...lines,
  ].join("\n");

describe("onlyHeartLessons", () => {
  const heart = [diff("+# Lessons", "+- remember Y (APP-1)"), diff("+- remember W (APP-1)")];
  const file = (...lines: string[]) => `${lines.join("\n")}\n`;
  const full = file("# Lessons", "- remember Z (APP-2)", "- remember Y (APP-1)", "- remember W (APP-1)");

  it("accepts a branch change made only of the heart's lines", () => {
    expect(
      onlyHeartLessons(diff("+# Lessons", "+- remember Y (APP-1)", "+- remember W (APP-1)"), heart, full),
    ).toBe(true);
  });

  it("accepts a heart line the default branch also gained, still in the file", () => {
    expect(onlyHeartLessons(diff("+- remember Y (APP-1)", "+- remember W (APP-1)"), heart, full)).toBe(true);
  });

  it("rejects a line the heart did not add", () => {
    const mine = file("# Lessons", "- remember Y (APP-1)", "- remember W (APP-1)", "- mine (APP-1)");
    expect(
      onlyHeartLessons(
        diff("+# Lessons", "+- remember Y (APP-1)", "+- remember W (APP-1)", "+- mine (APP-1)"),
        heart,
        mine,
      ),
    ).toBe(false);
  });

  it("rejects a removed line", () => {
    expect(onlyHeartLessons(diff("-- remember Z (APP-2)", "+- remember Y (APP-1)"), heart, full)).toBe(false);
  });

  it("rejects a branch that dropped a line the heart added", () => {
    const dropped = file("# Lessons", "- remember W (APP-1)");
    expect(onlyHeartLessons(diff("+# Lessons", "+- remember W (APP-1)"), heart, dropped)).toBe(false);
  });

  it("rejects a heart line added more times than the heart added it", () => {
    const twice = file("# Lessons", "- remember Y (APP-1)", "- remember Y (APP-1)", "- remember W (APP-1)");
    expect(
      onlyHeartLessons(
        diff("+# Lessons", "+- remember Y (APP-1)", "+- remember Y (APP-1)", "+- remember W (APP-1)"),
        heart,
        twice,
      ),
    ).toBe(false);
  });

  it("accepts a lesson the heart added again in a later run, present once", () => {
    const twice = [diff("+- remember Y (APP-1)"), diff("+- remember Y (APP-1)")];
    expect(
      onlyHeartLessons(diff("+- remember Y (APP-1)"), twice, file("# Lessons", "- remember Y (APP-1)")),
    ).toBe(true);
  });
});

describe("near-duplicate lessons", () => {
  const known = "# Lessons\n\n- Run the db container before the integration tests start (APP-1)\n";

  it("drops a lesson whose words overlap a line by at least 0.6 and names the line", () => {
    const { fresh, covered } = splitLessons(known, [
      { text: "Run the db container before the integration tests", card: "APP-2" },
      { text: "Never call tick from a listener", card: "APP-2" },
    ]);
    expect(fresh.map((l) => l.text)).toEqual(["Never call tick from a listener"]);
    expect(covered).toEqual([
      {
        text: "Run the db container before the integration tests",
        card: "APP-2",
        line: "Run the db container before the integration tests start (APP-1)",
      },
    ]);
  });

  it("keeps a lesson that shares few words with every line", () => {
    const lesson = { text: "Run the formatter before committing", card: "APP-2" };
    expect(freshLessons(known, [lesson])).toEqual([lesson]);
  });

  it("drops a near-duplicate of an earlier lesson of the same batch", () => {
    const a = { text: "Always mock the clock in scheduler tests", card: "APP-2" };
    const b = { text: "Always mock the clock in the scheduler tests", card: "APP-3" };
    expect(freshLessons(null, [a, b])).toEqual([a]);
  });
});

describe("the lessons service", () => {
  function service() {
    const repo = tempDir("lessons-svc");
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "t@t");
    git(repo, "config", "user.name", "t");
    mkdirSync(join(repo, ".claude/rules"), { recursive: true });
    writeFileSync(
      join(repo, LESSONS_FILE),
      "# Lessons\n\n- Run the db container before the integration tests start (APP-1)\n",
    );
    git(repo, "add", ".");
    git(repo, "commit", "-m", "seed");
    const project = { slug: "app", name: "App", repos: [{ name: "web", path: repo }] } as never;
    const db = new Db(":memory:");
    let clock = Date.parse("2026-12-05T00:00:00Z");
    const store = new LessonStore(db, () => new Date(clock));
    const age = () => {
      clock += 3 * 24 * 3_600_000;
    };
    const backend = new MemoryBackend();
    const statuses = new Map<string, string>();
    const problems: unknown[] = [];
    const service = new LessonsService({
      db,
      store,
      backend,
      cardIds: new CardIds(db),
      runner: {
        review: async () => ({ verdict: "approve", findings: [] }),
        waitForChecks: async () => "none",
        awaitApproval: async () => undefined,
        awaitingApproval: () => false,
        merging: new Set<string>(),
      } as never,
      worktreesDir: tempDir("lessons-wt"),
      projects: () => [project],
      cards: async () => [...backend.cards.values()],
      setCardStatus: async (_p, card, status) => {
        statuses.set(card.id, status);
      },
      cardStatus: (_p, id) => (statuses.get(id) as never) ?? null,
      approvalRisks: () => [],
      scope: () => ({ projects: {} }) as unknown as Settings["scope"],
      notify: () => {},
      mergeLock: (fn) => fn(),
      merged: () => {},
      problem: (e) => {
        problems.push(e);
      },
      now: () => new Date("2026-12-08T00:00:00Z"),
    });
    const publish = async () => {
      service.publishDue(() => true);
      await Promise.all(service.running());
    };
    const lessonCards = () => [...backend.cards.values()].filter((c) => /^(LESSONS|DOCS)-/.test(c.id));
    return { store, backend, service, publish, lessonCards, age, statuses, problems };
  }

  it("lists a lesson a line already covers in the pull request, without adding it", async () => {
    const s = service();
    const opened: string[] = [];
    const open = s.backend.openPullRequest.bind(s.backend);
    Object.assign(s.backend, {
      openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
        opened.push(String(args[5]));
        return open(args[0], args[1], args[2]);
      },
    });
    s.store.add("app", "web", "APP-2", [
      "Run the db container before the integration tests",
      ...Array.from(
        { length: LESSONS_CONSOLIDATE_AFTER - 1 },
        (_, i) => `distinct rule number${i} about topic${i} only`,
      ),
    ]);
    await s.publish();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain(
      "Run the db container before the integration tests (APP-2) — covered by: Run the db container before the integration tests start (APP-1)",
    );
    expect(opened[0]).not.toContain("- Run the db container before the integration tests (APP-2)\n");
  });

  it("creates one consolidation card after 10 added lines", async () => {
    const s = service();
    s.store.add(
      "app",
      "web",
      "APP-2",
      Array.from(
        { length: LESSONS_CONSOLIDATE_AFTER },
        (_, i) => `distinct rule number${i} about topic${i} only`,
      ),
    );
    await s.publish();
    const cards = s.lessonCards();
    expect(cards.map((c) => c.title)).toEqual([
      "Add the lessons learned to the project's rules",
      "Consolidate the lessons learned in the project's rules",
    ]);
    expect(s.store.addedSince("app", "web")).toBe(0);
  });

  it("creates the consolidation card with an id the scheduler can start, in Ready", async () => {
    const s = service();
    s.store.add(
      "app",
      "web",
      "APP-2",
      Array.from(
        { length: LESSONS_CONSOLIDATE_AFTER },
        (_, i) => `distinct rule number${i} about topic${i} only`,
      ),
    );
    await s.publish();
    const card = s.lessonCards().find((c) => c.title.startsWith("Consolidate"));
    expect(card?.status).toBe("ready");
    expect(card?.id).not.toMatch(/^(RESCUE|ADOPT|LESSONS)-/);
  });

  it("keeps the merged lessons card done when the consolidation card cannot be created", async () => {
    const s = service();
    s.store.add(
      "app",
      "web",
      "APP-2",
      Array.from(
        { length: LESSONS_CONSOLIDATE_AFTER },
        (_, i) => `distinct rule number${i} about topic${i} only`,
      ),
    );
    const create = s.backend.createCard.bind(s.backend);
    Object.assign(s.backend, {
      createCard: async (...args: Parameters<typeof create>) => {
        if (args[1].title.startsWith("Consolidate")) throw new Error("github down");
        return create(...args);
      },
    });
    s.problems.length = 0;
    await s.publish();
    expect(s.statuses.get("LESSONS-1")).toBe("done");
    expect(s.problems.map(String).join()).toContain("github down");
  });

  it("does not create a consolidation card with fewer than 10 added lines", async () => {
    const s = service();
    s.store.add("app", "web", "APP-2", ["distinct rule one about topic one only"]);
    s.store.added("app", "web", LESSONS_CONSOLIDATE_AFTER - 2);
    s.age();
    await s.publish();
    expect(s.lessonCards().map((c) => c.title)).toEqual(["Add the lessons learned to the project's rules"]);
    expect(s.store.addedSince("app", "web")).toBe(LESSONS_CONSOLIDATE_AFTER - 1);
  });

  it("keeps the count while another lessons pull request of the repository is open", async () => {
    const s = service();
    s.store.add("app", "web", "APP-2", ["distinct rule one about topic one only"]);
    s.store.added("app", "web", LESSONS_CONSOLIDATE_AFTER);
    s.age();
    (s.service as unknown as { publishing: Map<string, unknown> }).publishing.set("app/other", {
      run: Promise.resolve(),
      card: null,
    });
    await s.publish();
    expect(s.lessonCards()).toHaveLength(1);
    expect(s.store.addedSince("app", "web")).toBe(LESSONS_CONSOLIDATE_AFTER + 1);
  });
});
