import {
  addedLinesOfPatch,
  EffectIdSchema,
  EffectSchema,
  MAX_CHECKED_LINE_CHARS,
  MAX_GATE_DETAIL_CHARS,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { CandidateRefused } from "./candidate.ts";
import { carryOutChecks, carryOutGates } from "./carry-out-gates.ts";
import type { MarkLeft, PendingEffect } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { FakeChecks } from "./testing/checks.ts";
import { TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

/** The wait for the checks at the remote that comes once the gates of this machine passed. */
const checksOf: PendingEffect = {
  ...gatesOf,
  id: EffectIdSchema.parse("checks-of-the-step"),
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 5, purpose: "step" }),
};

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

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf)).toEqual({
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
    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);

    expect(answer).toMatchObject({ outcome: { kind: "failed", gate: "conflict-marks" } });
    expect(app.world.rounds).toEqual([]);
  });

  it("run as usual when another stream is the one with marks left", async () => {
    const app = leaving([{ path: "prices.txt", line: 1, text: "<<<<<<< HEAD" }]);
    const other = { ...gatesOf, stream: StreamIdSchema.parse("stream-2") };
    await app.workspaces.prepare(TEST_PROJECT, other.stream);

    expect(await carryOutGates(app, TEST_PROJECT, other)).toEqual({
      type: "ReportGates",
      outcome: { kind: "passed" },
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

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf)).toEqual({
      type: "ReportGates",
      outcome: { kind: "failed", gate: "candidate", certain: true, detail: why },
    });
    expect(app.world.rounds).toEqual([]);
  });

  it("report no more of those words than a report holds", async () => {
    const app = refusing(new CandidateRefused("x".repeat(MAX_GATE_DETAIL_CHARS + 1)));
    await app.workspaces.prepare(TEST_PROJECT, stream);

    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);
    if (answer.type !== "ReportGates" || answer.outcome.kind !== "failed") throw new Error("Not refused.");
    expect(answer.outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });

  it("fail, and refuse nothing, when the workspace could not take one for any other reason", async () => {
    const app = refusing(new Error("git add --all failed"));
    await app.workspaces.prepare(TEST_PROJECT, stream);

    await expect(carryOutGates(app, TEST_PROJECT, gatesOf)).rejects.toThrow("git add --all failed");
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
  const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);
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

const keyedProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  container: { image: "shop-checks:3" },
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});

const keyOfGitHub = ["gh", "p_", "Q7w".repeat(12)].join("");

async function gatesOfWorkHolding(path: string, content: string) {
  const checks = new FakeChecks();
  const app = testApplication({ project: keyedProject, checks });
  const workspace = await app.workspaces.prepare(keyedProject, stream);
  app.world.memory.write(workspace.path, path, content);
  const answer = await carryOutGates(app, keyedProject, gatesOf);
  return { app, checks, answer };
}

describe("the gates of a step whose candidate adds a key", () => {
  it("refuse it at once and for certain as keys, naming the file, the line and the kind, and never the key", async () => {
    const content = `export const name = "shop";\nexport const token = "${keyOfGitHub}";\n`;
    const { app, checks, answer } = await gatesOfWorkHolding("src/settings.ts", content);

    expect(answer).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "failed",
        gate: "keys",
        certain: true,
        detail: [
          "These lines that the change adds hold what looks like a key, or are too long to be checked for one:",
          "src/settings.ts, line 2: GitHub token",
          "Take each key out of the work: a key never goes into a repository. Read it from the environment when the program runs, and say in your report that a key was in your work, so that whoever owns it can replace it. A value that is made up and only looks like a key says so: it holds a word such as example, fake or placeholder.",
        ].join("\n"),
      },
    });
    const detail =
      answer.type === "ReportGates" && answer.outcome.kind === "failed" ? answer.outcome.detail : "";
    expect(detail).not.toContain(keyOfGitHub);
    expect(detail).not.toContain("Q7wQ7w");
    expect(detail).not.toContain("export const token");
    expect(app.world.rounds).toEqual([]);
    expect(app.world.candidates.exported).toEqual([]);
    expect(app.world.candidates.offered).toEqual([]);
    expect(app.world.memory.offered(stream)).toBeUndefined();
    expect(checks.judged).toEqual([]);
  });

  it("go on to the gates of the project as before when the value says it is made up, and then to the checks at its remote", async () => {
    const madeUp = ["gh", "p_", "example", "Q".repeat(29)].join("");
    const { app, checks, answer } = await gatesOfWorkHolding(
      "src/settings.ts",
      `export const token = "${madeUp}";\n`,
    );

    expect(answer).toEqual({ type: "ReportLocalGatesPassed" });
    expect(app.world.rounds).toHaveLength(1);
    const there = await carryOutChecks(app, keyedProject, checksOf);
    expect(there).toEqual({ type: "ReportGates", outcome: { kind: "passed" } });
    expect(app.world.candidates.offered).toHaveLength(1);
    expect(checks.judged).toEqual(app.world.candidates.offered);
  });

  it("refuse a line too long to check for a key, naming it, and run no gate", async () => {
    const long = "x".repeat(MAX_CHECKED_LINE_CHARS + 1);
    const { app, answer } = await gatesOfWorkHolding("data/table.json", `[\n${long}\n]\n`);

    expect(answer).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "failed",
        gate: "keys",
        certain: true,
        detail: [
          "These lines that the change adds hold what looks like a key, or are too long to be checked for one:",
          "data/table.json, line 2: line too long to check",
          "A line that long is not read for keys, so it is not let through: break it into shorter lines, or leave that file out of the work.",
        ].join("\n"),
      },
    });
    expect(app.world.rounds).toEqual([]);
    expect(app.world.candidates.exported).toEqual([]);
  });

  it("refuse it in a file whose name could not be read, saying so in place of the path", async () => {
    const app = testApplication({});
    await app.workspaces.prepare(TEST_PROJECT, stream);
    const patch = `+++ "b/not utf-8 \\377.txt"\t\n@@ -0,0 +1 @@\n+${keyOfGitHub}\n`;
    app.world.added = async () => addedLinesOfPatch(patch);
    const told = "\na file whose name git could not write, line 1: GitHub token\n";

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf)).toMatchObject({
      outcome: { kind: "failed", gate: "keys", detail: expect.stringContaining(told) },
    });
  });

  it("refuse it for any project, also one that names no remote and no container", async () => {
    const app = testApplication({});
    const workspace = await app.workspaces.prepare(TEST_PROJECT, stream);
    app.world.memory.write(workspace.path, "notes.txt", `the key is ${keyOfGitHub}\n`);

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf)).toMatchObject({
      outcome: { kind: "failed", gate: "keys", certain: true },
    });
    expect(app.world.rounds).toEqual([]);
  });
});
