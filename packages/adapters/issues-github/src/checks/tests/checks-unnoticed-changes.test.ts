import { afterEach, describe, expect, it } from "vitest";
import type { FakeAnswer } from "../../testing/fake-github.ts";
import {
  annotationsAt,
  COMMIT,
  checksOf,
  logAt,
  logThatBreaksOffAt,
  type Run,
  run,
  type Said,
  startedAfter,
} from "../../testing/judging.ts";
import { stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const wrongChanges = { name: "mutation", command: ["make-them-again"] };
const OPENING = "The mutation gate refused these lines of the change:";
const BLIND = "The mutation gate could tell nothing about this change.\n";

const passed = (name: string, id: number) => run(name, "completed", "success", id);
const failed = (name: string, id: number) => run(name, "completed", "failure", id);
const cancelled = (name: string, id: number) => run(name, "completed", "cancelled", id);
const endless = (name: string, id: number) => startedAfter(-11, run(name, "in_progress", null, id));

const listAt = (id: number, ...refused: readonly string[]) =>
  logAt(id, [OPENING, ...refused, "##[error]Process completed with exit code 1.", ""].join("\n"));

const ONE = { path: "src/price.ts", line: 12, wrong: "`round();` left out" };
const ONE_LISTED = listAt(4, "src/price.ts:12 `round();` left out");

async function judge(runs: Run[], more: Record<string, FakeAnswer>, said: Said = { wrongChanges }) {
  const { checks, project } = checksOf(await stage.open(), [runs], more, said);
  return checks.judge(project, COMMIT);
}

describe("a commit refused by the check that makes wrong changes", () => {
  it("is told with its lines, when it refused alone", async () => {
    const outcome = await judge([passed("verify", 3), failed("mutation shard 1", 4)], ONE_LISTED);
    expect(outcome).toHaveProperty("unnoticedChanges", { kind: "lines", lines: [ONE] });
  });

  it("is told with one list, of its shards and of the job that sums them up", async () => {
    const other = "src/cart.ts:3 `add();` left out";
    const logs = {
      ...ONE_LISTED,
      ...listAt(5, other),
      ...listAt(6, "src/price.ts:12 `round();` left out", "", OPENING, other),
    };
    const runs = [failed("mutation shard 1", 4), failed("mutation shard 2", 5), failed("mutation", 6)];
    const lines = [ONE, { path: "src/cart.ts", line: 3, wrong: "`add();` left out" }];
    expect(await judge(runs, logs)).toHaveProperty("unnoticedChanges", { kind: "lines", lines });
  });

  it("is told with the lines of every list of a log, also of one longer than the end that is kept of it", async () => {
    const other = { path: "src/cart.ts", line: 3, wrong: "`add();` left out" };
    const between = Array.from({ length: 1_000 }, (_, index) => `what the shard ${index} printed`);
    const logs = listAt(
      4,
      "src/price.ts:12 `round();` left out",
      ...between,
      OPENING,
      "src/cart.ts:3 `add();` left out",
    );
    const outcome = await judge([failed("mutation", 4)], logs);
    expect(outcome).toHaveProperty("unnoticedChanges", { kind: "lines", lines: [ONE, other] });
  });

  it("is told with how many lines, when they are more than the log holds", async () => {
    const refused = Array.from({ length: 21 }, (_, index) => `src/price.ts:${index + 1} one`);
    const outcome = await judge([failed("mutation", 4)], listAt(4, ...refused));
    expect(outcome).toHaveProperty("unnoticedChanges", { kind: "too_many_lines", count: 21 });
  });

  it.each<[string, Run, Record<string, FakeAnswer>]>([
    ["refused too", failed("verify", 5), logAt(5, "3 tests failed\n")],
    ["could tell nothing", failed("verify", 5), logAt(5, BLIND)],
    ["was dropped", cancelled("verify", 5), {}],
    ["did not end in time", endless("verify", 5), {}],
    ["left a log that cannot be read", failed("verify", 5), logThatBreaksOffAt(5, "3 tests")],
  ])("is told as not refused by it alone when another check %s", async (_how, other, more) => {
    const outcome = await judge([failed("mutation", 4), other], { ...ONE_LISTED, ...more });
    expect(outcome).toHaveProperty("unnoticedChanges", { kind: "not_alone" });
  });

  it("is told as not refused by it alone when another check had not ended while it was past its time", async () => {
    const runs = [failed("mutation", 4), endless("mutation shard 9", 6), run("verify", "queued", null, 5)];
    expect(await judge(runs, ONE_LISTED)).toHaveProperty("unnoticedChanges", { kind: "not_alone" });
  });

  it("is told as not refused by it alone when one check was dropped and another did not end in time", async () => {
    const runs = [failed("mutation", 4), cancelled("lint", 5), endless("verify", 6)];
    expect(await judge(runs, ONE_LISTED)).toHaveProperty("unnoticedChanges", { kind: "not_alone" });
  });

  it.each<[string, Record<string, FakeAnswer>]>([
    ["has no log", {}],
    ["has a log without a list", logAt(4, "3 went unnoticed\n")],
    ["tells a line without what is wrong", listAt(4, "src/price.ts:12")],
  ])("is told as one whose lines cannot be read when the check %s", async (_how, more) => {
    const outcome = await judge([failed("mutation", 4)], more);
    expect(outcome).toHaveProperty("unnoticedChanges", { kind: "unreadable" });
  });

  it("is told without lines in a project that does not name the check, and when another check refused", async () => {
    expect(await judge([failed("mutation", 4)], ONE_LISTED, {})).not.toHaveProperty("unnoticedChanges");
    expect(await judge([failed("mutation-report", 4)], ONE_LISTED)).not.toHaveProperty("unnoticedChanges");
  });
});

describe("a commit that the check that makes wrong changes did not end on", () => {
  const PAST_ITS_LIMIT = annotationsAt(4, ["The job has exceeded the maximum execution time of 1h15m0s"]);

  it.each<[string, Run[], Record<string, FakeAnswer>, string]>([
    ["alone", [passed("verify", 5)], {}, "unreadable"],
    ["beside one that was dropped", [cancelled("verify", 5)], {}, "not_alone"],
    ["beside one that could tell nothing", [failed("verify", 5)], logAt(5, BLIND), "not_alone"],
    [
      "beside one that was dropped and one that could tell nothing",
      [cancelled("lint", 6), failed("verify", 5)],
      logAt(5, BLIND),
      "not_alone",
    ],
  ])("is refused with no line when GitHub ended it at its limit %s", async (_how, others, more, kind) => {
    const outcome = await judge([cancelled("mutation", 4), ...others], { ...PAST_ITS_LIMIT, ...more });
    expect(outcome).toMatchObject({ kind: "failed", gate: "mutation", unnoticedChanges: { kind } });
  });

  it.each<[string, Run[], Record<string, FakeAnswer>, string]>([
    ["alone", [passed("verify", 5)], {}, "unreadable"],
    ["beside one that was dropped", [cancelled("verify", 5)], {}, "not_alone"],
    ["beside one that could tell nothing", [failed("verify", 5)], logAt(5, BLIND), "not_alone"],
    ["beside one that had not ended", [run("verify", "queued", null, 5)], {}, "not_alone"],
  ])(
    "is refused with no line when it is past the time of the project %s",
    async (_how, others, more, kind) => {
      const outcome = await judge([endless("mutation", 4), ...others], more);
      expect(outcome).toMatchObject({ kind: "failed", gate: "mutation", unnoticedChanges: { kind } });
    },
  );
});
