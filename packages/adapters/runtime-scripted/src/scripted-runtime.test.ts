import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunRequest } from "@boros/application";
import { describeVendorRuntime, runRequest } from "@boros/application/testing";
import { afterAll, describe, expect, it } from "vitest";
import { PROPOSALS_VARIABLE, ScriptedRuntime } from "./scripted-runtime.ts";

const outside = mkdtempSync(join(tmpdir(), "boros-script-"));
afterAll(() => rmSync(outside, { recursive: true, force: true }));

const workspace = join(outside, "workspace");
const runtime = new ScriptedRuntime();

function request(actions: unknown, attempt = 1): RunRequest {
  return runRequest({ path: workspace, attempt, instructions: JSON.stringify({ actions }) });
}

/** How a run with these actions ends. */
async function endingOf(actions: unknown, attempt = 1) {
  return (await runtime.start(request(actions, attempt))).ending;
}

describeVendorRuntime("the scripted runtime", {
  answered: () => ({ runtime, request: request([]) }),
  lasting: () => ({ runtime, request: request([{ kind: "wait", ms: 60_000 }]) }),
  order: () => new AbortController(),
});

describe("the scripted runtime", () => {
  it("ends at once when it is told to stop in the middle of a wait, and does nothing of what came next", async () => {
    const told = new AbortController();
    const actions = [
      { kind: "wait", ms: 60_000 },
      { kind: "write", path: "after-the-wait.txt", content: "too late" },
    ];
    const ended = runtime.start(request(actions), told.signal);
    told.abort();

    // why: no clock is read to see that it ended at once, since waiting out a minute, the longest wait of a script, outlives the time limit of a test; held by "takes a wait of a minute, the longest a script may ask for, and refuses a longer one"
    expect((await ended).ending).toEqual({ kind: "failed", why: "The script was told to stop." });
    expect(existsSync(join(workspace, "after-the-wait.txt"))).toBe(false);
  });

  it("writes and removes files inside the workspace, creating folders as needed", async () => {
    const ending = await endingOf([
      { kind: "write", path: "src/books/model.txt", content: "a book" },
      { kind: "write", path: "old.txt", content: "to remove" },
      { kind: "remove", path: "old.txt" },
    ]);
    expect(ending).toEqual({
      kind: "answered",
      answer: { status: "done", summary: "Carried out 3 actions." },
    });
    expect(readFileSync(join(workspace, "src/books/model.txt"), "utf8")).toBe("a book");
    expect(existsSync(join(workspace, "old.txt"))).toBe(false);
  });

  it("adds to the end of a file each time it runs, so two runs of one script differ", async () => {
    const actions = [{ kind: "append", path: "log/runs.txt", content: "ran\n" }];
    await endingOf(actions);
    await endingOf(actions);
    expect(readFileSync(join(workspace, "log/runs.txt"), "utf8")).toBe("ran\nran\n");
  });

  it.each(["../escaped.txt", "/tmp/absolute.txt", "src/../../escaped.txt", ".git/config"])(
    "refuses to touch %s, which is outside the workspace",
    async (path) => {
      const ending = await endingOf([{ kind: "write", path, content: "x" }]);
      expect(ending.kind).toBe("failed");
      expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
    },
  );

  it("removes a whole folder, and a path that is not there, as done", async () => {
    await endingOf([{ kind: "write", path: "gone/deep/file.txt", content: "x" }]);
    const ending = await endingOf([
      { kind: "remove", path: "gone" },
      { kind: "remove", path: "never-there.txt" },
    ]);
    expect(ending).toEqual({
      kind: "answered",
      answer: { status: "done", summary: "Carried out 2 actions." },
    });
    expect(existsSync(join(workspace, "gone"))).toBe(false);
  });

  it("goes on after a wait when it is not told to stop, whether or not it could be", async () => {
    const actions = [{ kind: "wait", ms: 0 }];
    const done = { kind: "answered", answer: { status: "done", summary: "Carried out 1 actions." } };
    expect((await runtime.start(request(actions))).ending).toEqual(done);
    expect((await runtime.start(request(actions), new AbortController().signal)).ending).toEqual(done);
  });

  it("says each thing that is wrong when the instructions are JSON but not a script", async () => {
    const outside = { kind: "write", path: "../escaped.txt", content: "x" };
    expect(await endingOf([outside, { ...outside, path: ".git/config" }])).toEqual({
      kind: "failed",
      why: "Not a script. A script may only touch files inside the workspace. A script may only touch files inside the workspace.",
    });
  });

  it("leaves a marker in a folder of the workspace that is not there yet", async () => {
    const actions = [{ kind: "postpone", ms: 0, marker: "markers/deep/come-back.marker" }];
    expect((await endingOf(actions)).kind).toBe("postponed");
    expect(existsSync(join(workspace, "markers/deep/come-back.marker"))).toBe(true);
    expect((await endingOf(actions)).kind).toBe("answered");
  });

  it("fails the run when the script says so, and stops there", async () => {
    const ending = await endingOf([
      { kind: "fail", why: "the tests do not pass" },
      { kind: "write", path: "never.txt", content: "x" },
    ]);
    expect(ending).toEqual({ kind: "failed", why: "the tests do not pass" });
    expect(existsSync(join(workspace, "never.txt"))).toBe(false);
  });

  it("fails only the attempts before the one the script names", async () => {
    const actions = [{ kind: "fail", why: "not yet", untilAttempt: 2 }];
    expect((await endingOf(actions, 1)).kind).toBe("failed");
    expect((await endingOf(actions, 2)).kind).toBe("answered");
  });

  it("fails the run when the instructions are not a script", async () => {
    const report = await runtime.start({ ...request([]), instructions: "Please add a book model." });
    expect(report.ending).toEqual({ kind: "failed", why: "Not a script. The instructions are not JSON." });
  });

  it("puts a run off once, by a marker it leaves in the workspace, and goes on the next time", async () => {
    const actions = [
      { kind: "postpone", ms: 5_000, marker: "come-back.marker" },
      { kind: "write", path: "after.txt", content: "done" },
    ];
    const before = Date.now();
    const first = await endingOf(actions);
    expect(first).toMatchObject({ kind: "postponed", why: "The script says to come back later." });
    expect(existsSync(join(workspace, "come-back.marker"))).toBe(true);
    expect(first.kind === "postponed" && first.until).toBeGreaterThanOrEqual(before + 5_000);
    expect(existsSync(join(workspace, "after.txt"))).toBe(false);

    expect((await endingOf(actions)).kind).toBe("answered");
    expect(existsSync(join(workspace, "come-back.marker"))).toBe(false);
    expect(readFileSync(join(workspace, "after.txt"), "utf8")).toBe("done");
  });

  it("answers a review with the reviewer that its route names, and touches nothing", async () => {
    const asked = (model: string | undefined, round: number) =>
      runtime.start(
        runRequest({
          path: workspace,
          purpose: "review",
          access: "read",
          attempt: round,
          instructions: "Review the change.",
          route: { runtime: "scripted", ...(model === undefined ? {} : { model }) },
        }),
      );
    const verdictOf = async (model: string | undefined, round = 1) => {
      const { ending } = await asked(model, round);
      return ending.kind === "answered" ? ending.answer : ending;
    };

    expect(await verdictOf(undefined)).toEqual({ verdict: "approve", findings: [] });
    expect(await verdictOf("reject")).toEqual({
      verdict: "reject",
      findings: [
        {
          path: "README.md",
          problem: "The scripted reviewer was told to find a problem.",
          evidence: "The route of the review names a reviewer that rejects.",
        },
      ],
    });
    expect(await verdictOf("reject-once", 1)).toMatchObject({ verdict: "reject" });
    expect(await verdictOf("reject-once", 2)).toMatchObject({ verdict: "approve" });
    expect(await verdictOf("nobody")).toEqual({
      kind: "failed",
      why: "The scripted runtime has no reviewer named nobody.",
    });
  });

  it("plans an intent that is already a plan, and no other", async () => {
    const written = { steps: [{ title: "Add the model", instructions: "{}" }], assumptions: [] };
    const asked = (intent: string) =>
      runtime.start(runRequest({ path: workspace, purpose: "plan", access: "read", instructions: intent }));

    expect((await asked(JSON.stringify(written))).ending).toEqual({ kind: "answered", answer: written });
    expect((await asked("Sell books in the shop.")).ending).toEqual({
      kind: "failed",
      why: "The scripted runtime plans only an intent that is a plan written in JSON.",
    });
  });

  it("answers an interview with the JSON of its instructions, never followed as a script, and with nothing else", async () => {
    const asked = async (instructions: string) => {
      const request = runRequest({ path: workspace, purpose: "interview", access: "read", instructions });
      return (await runtime.start(request)).ending;
    };
    const written = { understood: "Sell books.", any: ["shape", 1, null] };
    const script = { actions: [{ kind: "write", path: "interviewed.txt", content: "x" }] };

    expect(await asked(JSON.stringify(written))).toEqual({ kind: "answered", answer: written });
    expect(await asked(JSON.stringify(script))).toEqual({ kind: "answered", answer: script });
    expect(existsSync(join(workspace, "interviewed.txt"))).toBe(false);
    expect(await asked("Sell books in the shop.")).toEqual({
      kind: "failed",
      why: "The scripted runtime interviews only with an answer written in JSON.",
    });
  });

  it("proposes what the project wrote in its variable, nothing without it, and fails on what is no JSON", async () => {
    const asked = (environment: Record<string, string>) =>
      runtime.start(
        runRequest({
          path: workspace,
          purpose: "propose",
          access: "read",
          instructions: "The facts.",
          environment,
        }),
      );
    const written = { proposals: [{ name: "fix-tests", intent: "{}", evidence: ["a fact"] }] };

    expect((await asked({ BOROS_SCRIPTED_PROPOSALS: JSON.stringify(written) })).ending).toEqual({
      kind: "answered",
      answer: written,
    });
    expect((await asked({ OTHER: "{}" })).ending).toEqual({ kind: "answered", answer: { proposals: [] } });
    expect((await asked({ BOROS_SCRIPTED_PROPOSALS: "fix the tests" })).ending).toEqual({
      kind: "failed",
      why: "The scripted runtime proposes only what the variable BOROS_SCRIPTED_PROPOSALS says in JSON.",
    });
    expect(PROPOSALS_VARIABLE).toBe("BOROS_SCRIPTED_PROPOSALS");
  });

  it("answers a diagnosis with the diagnoser that its route names, and touches nothing", async () => {
    const asked = async (model: string | undefined) => {
      const route = { runtime: "scripted", ...(model === undefined ? {} : { model }) };
      const request = runRequest({ path: workspace, purpose: "diagnose", access: "read", route });
      return (await runtime.start(request)).ending;
    };
    const found = {
      cause: "The scripted diagnoser was told to find a cause.",
      evidence: "The route of the diagnosis names a diagnoser that finds one.",
      advice: "Follow the script of the step.",
    };

    expect(await asked(undefined)).toEqual({ kind: "answered", answer: found });
    expect(await asked("finds")).toEqual({ kind: "answered", answer: found });
    expect(await asked("finds-nothing")).toEqual({
      kind: "answered",
      answer: { opinion: "The step is hard." },
    });
    expect(await asked("toString")).toEqual({
      kind: "failed",
      why: "The scripted runtime has no diagnoser named toString.",
    });
    expect(existsSync(join(workspace, "one.txt"))).toBe(false);
  });

  it("plans again what is left with the plan that the intent holds for that, and with no other", async () => {
    const again = { steps: [{ title: "Add the route", instructions: "{}" }], assumptions: [] };
    const asked = async (intent: string) => {
      const request = runRequest({
        path: workspace,
        purpose: "replan",
        access: "read",
        instructions: intent,
      });
      return (await runtime.start(request)).ending;
    };
    const noNewPlan = {
      kind: "failed",
      why: "The scripted runtime plans again only an intent that is written in JSON and holds, under `replan`, the plan to answer.",
    };

    expect(await asked(JSON.stringify({ steps: [], replan: again }))).toEqual({
      kind: "answered",
      answer: again,
    });
    expect(await asked(JSON.stringify(again))).toEqual(noNewPlan);
    expect(await asked(JSON.stringify({ replan: "smaller steps" }))).toEqual(noNewPlan);
    expect(await asked("Sell books in the shop.")).toEqual(noNewPlan);
  });

  it("says how long it took and that it cost nothing", async () => {
    const before = Date.now();
    const report = await runtime.start(request([{ kind: "wait", ms: 30 }]));
    expect(report.usage.durationMs).toBeGreaterThanOrEqual(25);
    expect(report.usage.durationMs).toBeLessThanOrEqual(Date.now() - before);
    expect(report.usage.costMicroUsd).toBe(0);
    expect(report).not.toHaveProperty("session");
  });
});
