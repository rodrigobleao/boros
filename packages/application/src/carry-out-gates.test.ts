import { EffectIdSchema, EffectSchema, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { CandidateRefused } from "./candidate.ts";
import { carryOutChecks, carryOutGates } from "./carry-out-gates.ts";
import type { MarkLeft, PendingEffect } from "./ports.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { callsIn } from "./testing/deaths.ts";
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

const FIRST_COMMIT_AFTER_THE_TRUNK = "0000000000000000000000000000000000000001";
const SECOND_COMMIT_AFTER_THE_TRUNK = "0000000000000000000000000000000000000002";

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
      outcome: { kind: "passed", commit: FIRST_COMMIT_AFTER_THE_TRUNK, gates: ["tests"] },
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

const preparedProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-it"] }],
  gates: [
    { name: "types", command: ["check-the-types"] },
    { name: "tests", command: ["run-the-tests"] },
    { name: "lint", command: ["read-the-style"] },
  ],
});

const preparedProjectWithChecks = ProjectConfigSchema.parse({
  ...preparedProject,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});

const GATES_WITHOUT_THE_SETUP = ["types", "tests", "lint"];

describe("a round that passed on this machine", () => {
  it("names the commit it judged and the gates of the project in their order, and leaves the setup out", async () => {
    const app = testApplication({ project: preparedProject });
    await app.workspaces.prepare(preparedProject, stream);

    expect(await carryOutGates(app, preparedProject, gatesOf)).toStrictEqual({
      type: "ReportGates",
      outcome: { kind: "passed", commit: FIRST_COMMIT_AFTER_THE_TRUNK, gates: GATES_WITHOUT_THE_SETUP },
    });
    const ran = app.world.rounds.flatMap((round) => round.gates.map((gate) => gate.name));
    expect(ran).toEqual(["install", "types", "tests", "lint"]);
  });

  it.each([
    { where: "on this machine alone", project: preparedProject, there: {} },
    { where: "at the remote too", project: preparedProjectWithChecks, there: { remote: true } },
  ])("$where is in the log with its commit and its gates", async ({ project, there }) => {
    const app = testApplication({ project });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const passed = (await historyOf(app, stream)).filter(({ body }) => body.type === "GatesPassed");
    expect(passed.map(({ body }) => body)).toStrictEqual([
      {
        type: "GatesPassed",
        purpose: "step",
        commit: FIRST_COMMIT_AFTER_THE_TRUNK,
        gates: GATES_WITHOUT_THE_SETUP,
        ...there,
      },
    ]);
  });
});

async function passedOnThisMachine() {
  const app = testApplication({ project: preparedProjectWithChecks });
  await app.workspaces.prepare(preparedProjectWithChecks, stream);
  expect(await carryOutGates(app, preparedProjectWithChecks, gatesOf)).toEqual({
    type: "ReportLocalGatesPassed",
  });
  return app;
}

function passedAtTheRemoteOn(commit: string) {
  const outcome = { kind: "passed", commit, gates: GATES_WITHOUT_THE_SETUP, remote: true };
  return { type: "ReportGates", outcome };
}

describe("a round whose checks at the remote passed", () => {
  it("names the candidate that was kept, and not the commit made of it on a trunk that moved", async () => {
    const app = await passedOnThisMachine();
    app.world.memory.repository.land("notes.txt", "from elsewhere\n");

    const answer = await carryOutChecks(app, preparedProjectWithChecks, checksOf);
    expect(answer).toStrictEqual(passedAtTheRemoteOn(FIRST_COMMIT_AFTER_THE_TRUNK));
    expect(app.world.candidates.offered).toHaveLength(1);
    expect(app.world.candidates.offered).not.toContain(FIRST_COMMIT_AFTER_THE_TRUNK);
  });

  it("names the candidate that was renewed when none is kept any more", async () => {
    const app = await passedOnThisMachine();
    app.world.keptCandidate = async () => undefined;

    const answer = await carryOutChecks(app, preparedProjectWithChecks, checksOf);
    expect(answer).toStrictEqual(passedAtTheRemoteOn(SECOND_COMMIT_AFTER_THE_TRUNK));
  });

  it("names the gates alone, and makes no call that a process could die at, when the project names no checks any more", async () => {
    const app = await passedOnThisMachine();

    expect(await carryOutChecks(app, preparedProject, checksOf)).toStrictEqual({
      type: "ReportGates",
      outcome: { kind: "passed", gates: GATES_WITHOUT_THE_SETUP },
    });
    expect(await callsIn(app, (counted) => carryOutChecks(counted, preparedProject, checksOf))).toBe(0);
  });
});
