import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { freshLessons, LessonStore, onlyHeartLessons } from "./lessons";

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
      { text: "run the db", card: "APP-1" },
    ]);
    expect(fresh).toEqual([{ text: "run the db", card: "APP-1" }]);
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
