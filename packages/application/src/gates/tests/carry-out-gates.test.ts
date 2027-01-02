import { EffectIdSchema, EffectSchema, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { MarkLeft, PendingEffect } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";
import { CandidateRefused } from "../candidate.ts";
import { carryOutGates } from "../carry-out-gates.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

const OF_A_STEP = { purpose: "step" } as const;

const FIRST_COMMIT_AFTER_THE_TRUNK = "0000000000000000000000000000000000000001";

/** A world where only the stream under test has marks left, so that the stream is what is asked about. */
function leaving(marks: MarkLeft[]) {
  const app = testApplication({});
  app.world.onMarksLeft = (asked) => (asked === stream ? marks : []);
  return app;
}

describe("the gates of a step whose replanted files still hold conflict marks", () => {
  it("refuse it at once and for certain, naming each file and line, and run no gate", async () => {
    const app = leaving([
      { path: "src/prices.ts", line: 3, text: "<<<<<<< HEAD" },
      { path: "README.md", line: 12, text: ">>>>>>> 1a2b3c" },
    ]);

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP)).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "failed",
        gate: "conflict-marks",
        certain: true,
        detail: [
          "These lines of the files that clashed with the trunk still start with a conflict mark of git:",
          "src/prices.ts, line 3: <<<<<<< HEAD",
          "README.md, line 12: >>>>>>> 1a2b3c",
          "A file may hold more of them than are listed. Settle the whole of each file, keeping what both versions meant, and leave no mark behind.",
        ].join("\n"),
      },
    });
    expect(app.world.rounds).toEqual([]);
  });

  it("refuse it for one line left", async () => {
    const app = leaving([{ path: "prices.txt", line: 1, text: "<<<<<<< HEAD" }]);
    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP);

    expect(answer).toMatchObject({ outcome: { kind: "failed", gate: "conflict-marks" } });
    expect(app.world.rounds).toEqual([]);
  });

  it("run as usual when another stream is the one with marks left", async () => {
    const app = leaving([{ path: "prices.txt", line: 1, text: "<<<<<<< HEAD" }]);
    const other = { ...gatesOf, stream: StreamIdSchema.parse("stream-2") };
    await app.workspaces.prepare(TEST_PROJECT, other.stream);

    expect(await carryOutGates(app, TEST_PROJECT, other, OF_A_STEP)).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "passed",
        commit: FIRST_COMMIT_AFTER_THE_TRUNK,
        gates: ["tests"],
        times: timesOfFakeGates("tests"),
      },
    });
    expect(app.world.rounds).toHaveLength(1);
  });
});

/** A world whose workspace answers this in place of a candidate, by throwing it. */
function refusing(thrown: Error) {
  const app = testApplication({});
  app.world.candidate = () => Promise.reject(thrown);
  return app;
}

describe("the gates of a step of which the workspace gives no candidate", () => {
  const why = "A run made a repository inside the workspace, at vendor/tool. boros commits none.";

  it("refuse it at once and for certain, in the words of the workspace, and run no gate", async () => {
    const app = refusing(new CandidateRefused(why));
    await app.workspaces.prepare(TEST_PROJECT, stream);

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP)).toEqual({
      type: "ReportGates",
      outcome: { kind: "failed", gate: "candidate", certain: true, detail: why },
    });
    expect(app.world.rounds).toEqual([]);
  });

  it("report no more of those words than a report holds", async () => {
    const app = refusing(new CandidateRefused("x".repeat(MAX_GATE_DETAIL_CHARS + 1)));
    await app.workspaces.prepare(TEST_PROJECT, stream);

    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP);
    if (answer.type !== "ReportGates" || answer.outcome.kind !== "failed") throw new Error("Not refused.");
    expect(answer.outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });

  it("fail, and refuse nothing, when the workspace could not take one for any other reason", async () => {
    const app = refusing(new Error("git add --all failed"));
    await app.workspaces.prepare(TEST_PROJECT, stream);

    await expect(carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP)).rejects.toThrow(
      "git add --all failed",
    );
    expect(app.world.rounds).toEqual([]);
  });
});

describe("a stream whose workspace gives no candidate of its first run", () => {
  it("has the next run told why, in the words of the workspace, and enters once a candidate is taken", async () => {
    const why = "A run made a repository inside the workspace, at vendor/tool. boros commits none.";
    const app = testApplication({});
    const take = app.world.candidate;
    let asked = 0;
    app.world.candidate = (...round) =>
      asked++ === 0 ? Promise.reject(new CandidateRefused(why)) : take(...round);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(kinds.filter((kind) => kind === "GatesFailed")).toHaveLength(1);
    expect(kinds).not.toContain("GatesAskedAgain");
    const again = app.world.requests.find(
      (request) => request.purpose === "implement" && request.attempt === 2,
    );
    expect(`${again?.brief.opening ?? ""}\n${again?.brief.followUp ?? ""}`).toContain(why);
  });
});

/** What the gates report of a round whose one gate refused the work and printed this. */
async function reportedOf(detail: string): Promise<string> {
  const app = testApplication({});
  app.world.onGates = () => ({ kind: "failed", gate: "tests", detail });
  await app.workspaces.prepare(TEST_PROJECT, stream);
  const answer = await carryOutGates(app, TEST_PROJECT, gatesOf, OF_A_STEP);
  if (answer.type !== "ReportGates" || answer.outcome.kind !== "failed") throw new Error("No gate refused.");
  return answer.outcome.detail;
}

describe("what a gate printed, when it is more than a report holds", () => {
  const end = `${"y".repeat(MAX_GATE_DETAIL_CHARS)}\nexpected 2, got 3`;

  it("is reported whole when it fits, to the last character that does", async () => {
    const fits = `a heading\n${"x".repeat(MAX_GATE_DETAIL_CHARS - 10)}`;
    expect(fits).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(await reportedOf(fits)).toBe(fits);
  });

  it("keeps its first line and its end, and says where the middle is not shown", async () => {
    const heading = "The check verify at the remote ended as failure. https://example.test/runs/7\n";
    const reported = await reportedOf(`${heading}The end of what it printed:\n${end}`);

    expect(reported.startsWith(`${heading}[what came between is not shown]\ny`)).toBe(true);
    expect(reported.endsWith("y\nexpected 2, got 3")).toBe(true);
    expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });

  it("keeps a first line of up to 300 characters, and takes a longer one for output like the rest", async () => {
    const longest = `${"h".repeat(299)}\n`;
    const kept = await reportedOf(`${longest}${end}`);
    expect(kept.startsWith(`${longest}[what came between is not shown]\ny`)).toBe(true);
    expect(kept).toHaveLength(MAX_GATE_DETAIL_CHARS);

    const cut = await reportedOf(`h${longest}${end}`);
    expect(cut.startsWith("[the start of the output is not shown]\ny")).toBe(true);
    expect(cut.endsWith("y\nexpected 2, got 3")).toBe(true);
    expect(cut).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });

  it("keeps only the end of output that is one line, as it is marked", async () => {
    const reported = await reportedOf(`${"x".repeat(MAX_GATE_DETAIL_CHARS)}the end`);
    expect(reported).toMatch(/^\[the start of the output is not shown\]\nx+the end$/);
    expect(reported).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });
});
