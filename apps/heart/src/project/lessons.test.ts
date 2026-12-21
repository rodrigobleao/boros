import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, lessonsSection, type Settings } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { git } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { type CardsBackend, MemoryBackend } from "../core/backend";
import { CardIds } from "../db/card-ids";
import { Db } from "../db/database";
import { nextRoundStep } from "../pipeline/runner/reviewing";
import { blockers, frozenContracts } from "../scheduler/select";
import { GENERAL_LESSONS_FILE } from "./lesson-areas";
import {
  consolidationTitle,
  freshLessons,
  LESSONS_FILE,
  LessonStore,
  LessonsService,
  onlyHeartLessons,
  splitLessons,
} from "./lessons";

/** Lesson settings with one area, `db`, for lessons that name the database; 10 added lines or 20 lessons consolidate. */
const LESSONS = lessonsSection.parse({
  consolidateAfter: 10,
  maxLines: 20,
  defaults: { general: ["pnpm"], areas: { db: { paths: ["src/db/**"], words: ["db"] } } },
  projects: {},
});
const LESSONS_CONSOLIDATE_AFTER = LESSONS.consolidateAfter;
const DB_FILE = ".claude/rules/lessons/db.md";

const HOUR = 60 * 60_000;

/** The configured default card budget the tests hand to the service (`cards.defaultTokenBudget`). */
const DEFAULT_CARD_BUDGET = 300_000;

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

const spawnGit = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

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

  it("opens at most lessons.cardsPerDay lessons pull requests a day per project (boros#1703)", () => {
    const s = store();
    s.learn(10);
    expect(s.lessons.due(1)).toEqual(DUE);
    s.lessons.started("app");
    s.lessons.published("app", "web", s.lessons.pending("app", "web"));
    s.learn(10, 10);
    s.later(23);
    expect(s.lessons.due(1)).toEqual([]);
    expect(s.lessons.due(2)).toEqual(DUE);
    s.later(1);
    expect(s.lessons.due(1)).toEqual(DUE);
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
  function service({ legacy = false }: { legacy?: boolean } = {}) {
    const repo = tempDir("lessons-svc");
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "t@t");
    git(repo, "config", "user.name", "t");
    mkdirSync(join(repo, ".claude/rules/lessons"), { recursive: true });
    const seed = "# Lessons\n\n- Run the db container before the integration tests start (APP-1)\n";
    writeFileSync(join(repo, legacy ? LESSONS_FILE : DB_FILE), seed);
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
    const approvals: string[] = [];
    const service = new LessonsService({
      db,
      store,
      backend,
      cardIds: new CardIds(db),
      runner: {
        review: async () => ({ verdict: "approve", findings: [] }),
        waitForChecks: async () => "none",
        awaitApproval: async (_project: string, card: string) => {
          approvals.push(card);
        },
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
      scope: () => ({ projects: {} }) as unknown as Settings["scope"],
      lessons: () => LESSONS,
      defaultTokenBudget: () => DEFAULT_CARD_BUDGET,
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
    /** A lesson file as the lessons card's branch left it (null: not there). */
    const onBranch = (file: string, card = "LESSONS-1"): string | null => {
      const shown = spawnGit(repo, ["show", `docs/${card}-lessons:${file}`]);
      return shown.status === 0 ? shown.stdout : null;
    };
    /** Open the pull requests' bodies to the test. */
    const bodies: string[] = [];
    const open = backend.openPullRequest.bind(backend);
    Object.assign(backend, {
      openPullRequest: async (...args: Parameters<CardsBackend["openPullRequest"]>) => {
        bodies.push(String(args[5]));
        return open(args[0], args[1], args[2]);
      },
    });
    return {
      approvals,
      repo,
      store,
      backend,
      service,
      publish,
      lessonCards,
      age,
      statuses,
      problems,
      onBranch,
      bodies,
    };
  }

  it("merges lessons without approval even when every risk is listed", async () => {
    const s = service();
    s.store.add("app", "web", "APP-2", ["Check the registry before running npm publish"]);
    s.age();
    await s.publish();
    expect(s.approvals).toEqual([]);
    expect(s.statuses.get("LESSONS-1")).toBe("done");
    expect(s.backend.prs[0]?.merged).toBe(true);
  });

  it("lists a lesson a line already covers in the pull request, without adding it", async () => {
    const s = service();
    const opened = s.bodies;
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

  it("creates one consolidation card for the area file that got 10 added lines", async () => {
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
      consolidationTitle(GENERAL_LESSONS_FILE),
    ]);
    expect(cards[1]?.writeScope).toEqual([GENERAL_LESSONS_FILE]);
    expect(s.store.addedSince("app", "web", GENERAL_LESSONS_FILE)).toBe(0);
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

  it("drafts the consolidation card with the configured default card budget, not 1", async () => {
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
    expect(card?.tokenBudget).toBe(DEFAULT_CARD_BUDGET);
  });

  it("sends a consolidation card back to its fang after a first review that asks for changes at 54345 tokens", async () => {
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
    const step = nextRoundStep({
      risk: card?.risk ?? "low",
      round: 1,
      open: 1,
      previousOpen: null,
      stalled: 0,
      maxReviewRounds: 2,
      reviewRoundCap: 6,
      rescueReached: false,
      tokensUsed: 54_345,
      tokenBudget: card?.tokenBudget ?? 0,
    });
    expect(step).toEqual({ kind: "fix", by: "fang", stalled: 0 });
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
    s.store.added("app", "web", GENERAL_LESSONS_FILE, LESSONS_CONSOLIDATE_AFTER - 2);
    s.age();
    await s.publish();
    expect(s.lessonCards().map((c) => c.title)).toEqual(["Add the lessons learned to the project's rules"]);
    expect(s.store.addedSince("app", "web", GENERAL_LESSONS_FILE)).toBe(LESSONS_CONSOLIDATE_AFTER - 1);
  });

  it("keeps the count while another lessons pull request of the repository is open", async () => {
    const s = service();
    s.store.add("app", "web", "APP-2", ["distinct rule one about topic one only"]);
    s.store.added("app", "web", GENERAL_LESSONS_FILE, LESSONS_CONSOLIDATE_AFTER);
    s.age();
    (s.service as unknown as { publishing: Map<string, unknown> }).publishing.set("app/other", {
      run: Promise.resolve(),
      card: null,
    });
    await s.publish();
    expect(s.lessonCards()).toHaveLength(1);
    expect(s.store.addedSince("app", "web", GENERAL_LESSONS_FILE)).toBe(LESSONS_CONSOLIDATE_AFTER + 1);
  });

  it("writes each lesson into the file of its area, or the general file, with the area's paths", async () => {
    const s = service();
    s.store.add("app", "web", "APP-2", ["Never share a db handle across workers", "Run pnpm install first"]);
    s.age();
    await s.publish();
    expect(s.statuses.get("LESSONS-1")).toBe("done");
    const db = s.onBranch(DB_FILE) ?? "";
    expect(db).toContain("- Never share a db handle across workers (APP-2)");
    const general = s.onBranch(GENERAL_LESSONS_FILE) ?? "";
    expect(general).toContain("- Run pnpm install first (APP-2)");
    expect(general).not.toMatch(/^---/);
    expect(s.onBranch(LESSONS_FILE)).toBeNull();
    expect(s.bodies[0]).toContain(`\`${DB_FILE}\`:\n\n- Never share a db handle across workers (APP-2)`);
  });

  it("starts a new area file with the area's paths frontmatter", async () => {
    const s = service();
    git(s.repo, "rm", "-q", DB_FILE);
    git(s.repo, "commit", "-qm", "no area file");
    s.store.add("app", "web", "APP-2", ["Never share a db handle across workers"]);
    s.age();
    await s.publish();
    expect(s.onBranch(DB_FILE)).toMatch(/^---\npaths:\n {2}- "src\/db\/\*\*"\n---\n/);
  });

  it("moves the legacy file's lessons into the area files and deletes it", async () => {
    const s = service({ legacy: true });
    s.store.add("app", "web", "APP-2", ["Run pnpm install first"]);
    s.age();
    await s.publish();
    expect(s.onBranch(LESSONS_FILE)).toBeNull();
    expect(s.onBranch(DB_FILE)).toContain(
      "- Run the db container before the integration tests start (APP-1)",
    );
    expect(s.bodies[0]).toContain(`\`${LESSONS_FILE}\` is deleted: its 1 lessons moved into the area files.`);
  });

  it("writes the branch again on the new layout when the default branch moved, never recreating the legacy file", async () => {
    const s = service({ legacy: true });
    // The layout changes on the default branch while the lessons card waits for its review.
    const review = async () => {
      const files = join(s.repo, ".claude/rules/lessons");
      mkdirSync(files, { recursive: true });
      writeFileSync(join(files, "db.md"), readFileSync(join(s.repo, LESSONS_FILE), "utf8"));
      git(s.repo, "rm", "-q", LESSONS_FILE);
      git(s.repo, "add", "-A");
      git(s.repo, "commit", "-qm", "lessons by area");
      return { verdict: "approve" as const, findings: [] };
    };
    Object.assign((s.service as unknown as { d: { runner: object } }).d.runner, { review });
    s.store.add("app", "web", "APP-2", ["Never share a db handle across workers", "Run pnpm install first"]);
    s.age();
    await s.publish();
    expect(s.statuses.get("LESSONS-1")).toBe("done");
    expect(
      git(s.repo, "diff", "--name-status", "main", "docs/LESSONS-1-lessons").trim().split("\n").sort(),
    ).toEqual([`A\t${GENERAL_LESSONS_FILE}`, `M\t${DB_FILE}`]);
    expect(s.onBranch(LESSONS_FILE)).toBeNull();
    expect((s.onBranch(DB_FILE) ?? "").match(/Run the db container/g)).toHaveLength(1);
  });

  it("creates a consolidation card for an area file past the size cap, however few lines were added", async () => {
    const s = service();
    writeFileSync(
      join(s.repo, DB_FILE),
      `# Lessons\n\n${Array.from({ length: LESSONS.maxLines }, (_, i) => `- db rule ${i} on table${i} (APP-1)`).join("\n")}\n`,
    );
    git(s.repo, "commit", "-qam", "a full area");
    s.store.add("app", "web", "APP-2", ["Never share a db handle across workers"]);
    s.age();
    await s.publish();
    const consolidation = s.lessonCards().find((c) => c.title === consolidationTitle(DB_FILE));
    expect(consolidation?.writeScope).toEqual([DB_FILE]);
    expect(consolidation?.status).toBe("ready");
    expect(consolidation?.acceptance).toContain(`\`${DB_FILE}\` holds at most ${LESSONS.maxLines} lessons.`);
    expect(s.lessonCards().filter((c) => c.title.startsWith("Consolidate"))).toHaveLength(1);
  });

  it("creates no second consolidation card for a file whose card is still open", async () => {
    const s = service();
    writeFileSync(
      join(s.repo, DB_FILE),
      `# Lessons\n\n${Array.from({ length: LESSONS.maxLines + 1 }, (_, i) => `- db rule ${i} on table${i} (APP-1)`).join("\n")}\n`,
    );
    git(s.repo, "commit", "-qam", "a full area");
    s.store.add("app", "web", "APP-2", ["Never share a db handle across workers"]);
    s.age();
    await s.publish();
    s.store.add("app", "web", "APP-3", ["Close every db cursor you open"]);
    s.age();
    await s.publish();
    expect(s.lessonCards().filter((c) => c.title === consolidationTitle(DB_FILE))).toHaveLength(1);
  });

  it("creates one consolidation card a day that covers every lesson file due (boros#1703)", async () => {
    const s = service();
    writeFileSync(
      join(s.repo, DB_FILE),
      `# Lessons\n\n${Array.from({ length: LESSONS.maxLines + 1 }, (_, i) => `- db rule ${i} on table${i} (APP-1)`).join("\n")}\n`,
    );
    git(s.repo, "commit", "-qam", "a full area");
    s.store.added("app", "web", GENERAL_LESSONS_FILE, LESSONS_CONSOLIDATE_AFTER - 1);
    s.store.add("app", "web", "APP-2", ["Run pnpm install first"]);
    s.age();
    await s.publish();
    const consolidations = () => s.lessonCards().filter((c) => c.title.startsWith("Consolidate"));
    expect(consolidations()).toHaveLength(1);
    expect(consolidations()[0]?.title).toBe(consolidationTitle(DB_FILE, GENERAL_LESSONS_FILE));
    expect(consolidations()[0]?.writeScope).toEqual([DB_FILE, GENERAL_LESSONS_FILE]);
    expect(consolidations()[0]?.acceptance).toContain(
      `\`${DB_FILE}\` holds at most ${LESSONS.maxLines} lessons.`,
    );
    // The same day, a third file due waits for the next day's card.
    s.store.added("app", "web", ".claude/rules/lessons/tests.md", LESSONS_CONSOLIDATE_AFTER);
    s.store.add("app", "web", "APP-3", ["Close every db cursor you open"]);
    s.age();
    await s.publish();
    expect(consolidations()).toHaveLength(1);
  });

  it("starts other Ready cards while a lessons file is above its cap and its consolidation card is open (boros#1703)", async () => {
    const s = service();
    await s.backend.createCard({ slug: "app" } as never, {
      ...Card.parse({
        id: "APP-9",
        title: "Other work",
        project: "app",
        repo: "web",
        type: "feat",
        risk: "low",
        status: "ready",
        version: "v1",
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        references: [],
        writeScope: ["src/app.ts"],
        tokenBudget: DEFAULT_CARD_BUDGET,
        acceptance: ["It works."],
        createdAt: "2026-12-07T00:00:00Z",
      }),
    });
    writeFileSync(
      join(s.repo, DB_FILE),
      `# Lessons\n\n${Array.from({ length: LESSONS.maxLines + 1 }, (_, i) => `- db rule ${i} on table${i} (APP-1)`).join("\n")}\n`,
    );
    git(s.repo, "commit", "-qam", "a full area");
    s.store.add("app", "web", "APP-2", ["Never share a db handle across workers"]);
    s.age();
    await s.publish();
    const cards = [...s.backend.cards.values()];
    const consolidation = cards.find((c) => c.title === consolidationTitle(DB_FILE));
    expect(consolidation?.status).toBe("ready");
    expect(consolidation?.dependsOn).toEqual([]);
    const other = cards.find((c) => c.id === "APP-9");
    expect(other?.status).toBe("ready");
    expect(other?.dependsOn).toEqual([]);
    expect(
      other ? blockers(other, new Map(cards.map((c) => [c.id, c])), frozenContracts(cards)) : ["missing"],
    ).toEqual([]);
  });
});

describe("heart-made card budgets", () => {
  it("no production code drafts a card with a literal token budget of 1", () => {
    const src = join(import.meta.dirname, "..");
    const literal = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".fixture.ts"))
      .filter((f) => /tokenBudget:\s*1\s*[,}\n]/.test(readFileSync(join(src, f), "utf8")));
    expect(literal).toEqual([]);
  });
});
