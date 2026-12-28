import { CommitIdSchema, type StreamCommand, type StreamEvent } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  CHECKED_PROJECT,
  FINDING,
  followedBy,
  heldAfterAClash,
  plainLog,
  RECORDED_PROJECT,
  REVIEWED_POLICY,
  riskyChange,
} from "../../testing/record-logs.ts";
import { fromOwner, historyOf, oneStep, plan, stream, tell } from "../../testing/requests.ts";
import { recordTextOf } from "../change-text.ts";

describe("what a record says of the gates and the checks that passed", () => {
  const commit = CommitIdSchema.parse("89abcdef0123456789abcdef0123456789abcdef");
  const passed = { type: "GatesPassed", purpose: "integration" } as const;
  const ofOtherGatesNow = ProjectConfigSchema.parse({
    ...RECORDED_PROJECT,
    gates: [{ name: "gate-of-now", command: ["run-another"] }],
  });

  it("says from the log which gates passed, on which commit, and that the checks did, whatever the project file names now", async () => {
    const gates = ["types", "tests `all`"];
    const history = followedBy(await plainLog(), { ...passed, commit, gates, remote: true });
    const { body } = recordTextOf(ofOtherGatesNow, stream, history);

    expect(body).toContain(
      "What judged it:\n\n- The gates of the project that passed at the commit 89abcdef0123456789abcdef0123456789abcdef: `types`, `tests 'all'`.\n- The checks at its remote: passed.\n- Risk tier: T1.",
    );
    expect(body).not.toContain("gate-of-now");
  });

  it("says nothing of checks when the log names the gates alone, though the project file names checks now", async () => {
    const history = followedBy(await plainLog(), { ...passed, commit, gates: ["types"] });

    expect(recordTextOf(CHECKED_PROJECT, stream, history).body).toContain(
      "What judged it:\n\n- The gates of the project that passed at the commit 89abcdef0123456789abcdef0123456789abcdef: `types`.\n- Risk tier: T1.",
    );
  });

  it("names ten gates at most, and counts the others", async () => {
    const plain = await plainLog();
    const names = Array.from({ length: 11 }, (_, index) => `g${index + 1}`);
    const ten = followedBy(plain, { ...passed, commit, gates: names.slice(0, 10) });
    const eleven = followedBy(plain, { ...passed, commit, gates: names });

    expect(recordTextOf(RECORDED_PROJECT, stream, ten).body).toContain(
      "- The gates of the project that passed at the commit 89abcdef0123456789abcdef0123456789abcdef: `g1`, `g2`, `g3`, `g4`, `g5`, `g6`, `g7`, `g8`, `g9`, `g10`.\n",
    );
    expect(recordTextOf(RECORDED_PROJECT, stream, eleven).body).toContain(
      "- The gates of the project that passed at the commit 89abcdef0123456789abcdef0123456789abcdef: `g1`, `g2`, `g3`, `g4`, `g5`, `g6`, `g7`, `g8`, `g9`, `g10`, and 1 more.\n",
    );
  });

  it("says that the project had no gate, and no commit when the log names none", async () => {
    const plain = await plainLog();
    const noGate = followedBy(plain, { ...passed, commit, gates: [] });
    const noCommit = followedBy(plain, { ...passed, gates: ["types"] });

    expect(recordTextOf(RECORDED_PROJECT, stream, noGate).body).toContain(
      "- The gates of the project that passed at the commit 89abcdef0123456789abcdef0123456789abcdef: none, since the project had none.\n",
    );
    expect(recordTextOf(RECORDED_PROJECT, stream, noCommit).body).toContain(
      "- The gates of the project that passed: `types`.\n",
    );
  });

  it("says it from the project file for a log whose last round names no gates", async () => {
    const history = followedBy(await plainLog(), passed);

    expect(recordTextOf(RECORDED_PROJECT, stream, history).body).toContain(
      "What judged it:\n\n- The gates of the project: passed.\n- Risk tier: T1.",
    );
    expect(recordTextOf(CHECKED_PROJECT, stream, history).body).toContain(
      "What judged it:\n\n- The gates of the project: passed.\n- The checks at its remote: passed.\n- Risk tier: T1.",
    );
  });
});

describe("what a record says of the gates that were asked again", () => {
  const refusal = (gate: string): StreamEvent => ({
    type: "GatesAskedAgain",
    purpose: "step",
    gate,
    detail: "1 failed",
  });
  const passed: StreamEvent = { type: "GatesPassed", purpose: "step" };

  it("names each gate that refused and then passed on the same work, once, in the order they refused", async () => {
    const history = followedBy(
      await plainLog(),
      refusal("tests"),
      refusal("lint `all`"),
      refusal("tests"),
      passed,
    );

    expect(recordTextOf(RECORDED_PROJECT, stream, history).body).toContain(
      "- The gates of the project: passed.\n- Asked again after a refusal that did not repeat: `tests`, `lint 'all'`.\n- Risk tier: T1.",
    );
  });

  it("does not name a gate whose refusal repeated: that work was sent back", async () => {
    const failed: StreamEvent = { type: "GatesFailed", purpose: "step", gate: "tests", detail: "1 failed" };
    const history = followedBy(await plainLog(), refusal("tests"), failed);

    expect(recordTextOf(RECORDED_PROJECT, stream, history).body).not.toContain("Asked again");
  });

  it("names ten of them at most, and counts the others", async () => {
    const plain = await plainLog();
    const names = Array.from({ length: 11 }, (_, index) => `gate-${index + 1}`);
    const ten = followedBy(plain, ...names.slice(0, 10).map(refusal), passed);
    const eleven = followedBy(plain, ...names.map(refusal), passed);

    expect(recordTextOf(RECORDED_PROJECT, stream, ten).body).toContain("`gate-9`, `gate-10`.\n");
    expect(recordTextOf(RECORDED_PROJECT, stream, eleven).body).toContain(
      "`gate-9`, `gate-10`, and 1 more.\n",
    );
  });
});

describe("what a record says of the tier of a change and of its review", () => {
  it("says at which round the reviewer approved it, and nothing of findings when there were none", async () => {
    const app = testApplication({ policy: REVIEWED_POLICY });
    app.world.onChange = riskyChange;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const { body } = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));

    expect(body).toContain(
      "- Risk tier: T2. `package.json is T2.`\n- Review by another model: approved at round 1.\n\nWhat it cost:",
    );
  });

  it("counts the findings of the rounds that sent the work back, and repeats none", async () => {
    const app = testApplication({ policy: REVIEWED_POLICY });
    app.world.onChange = riskyChange;
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1
        ? { verdict: "reject", findings: [FINDING, { ...FINDING, path: "src/price.ts" }] }
        : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const { body } = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));

    expect(body).toContain(
      "- Review by another model: approved at round 2.\n- Findings of earlier rounds, answered before the approval: 2.\n\nWhat it cost:\n\n- Sessions of an agent: 4\n- Tokens: 4400",
    );
  });

  it("says that someone let it in afterwards, when its tier is above what its request lets into the trunk by itself", async () => {
    const app = testApplication({ policy: REVIEWED_POLICY });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await tell(app, stream, { type: "AuthorizeStream" });
    const { body } = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));

    expect(body).toContain(
      "- Risk tier: T3. `.env.production is T3.`\n- Review by another model: approved at round 1.\n- Let into the trunk afterwards by whoever answers for the project: its tier is above what its request lets in by itself.\n\nWhat it cost:",
    );
  });

  it("says under which earlier commit the owner let it in, when it was only repaired for a trunk that took other work first", async () => {
    const history = await heldAfterAClash();
    const authorized = history.find(({ body }) => body.type === "StreamAuthorized")?.body;
    const held = history.find(({ body }) => body.type === "AuthorizationHeld")?.body;
    if (authorized?.type !== "StreamAuthorized" || held?.type !== "AuthorizationHeld") {
      throw new Error("The authorization did not hold.");
    }
    expect(held.from).toBe(authorized.head);
    expect(held.head).not.toBe(authorized.head);
    const { body } = recordTextOf(RECORDED_PROJECT, stream, history);

    expect(body).toContain(
      `- Review by another model: approved at round 1.\n- Let into the trunk under the authorization that whoever answers for the project gave at the earlier commit ${authorized.head}: since then the change was only repaired for a trunk that took other work first, and is not above what was let in.\n\nWhat it cost:`,
    );
    expect(body).not.toContain("Let into the trunk afterwards");
  });

  it("says up to which tier the request lets its change in by itself, when the request named one", async () => {
    const app = testApplication({ policy: REVIEWED_POLICY });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    const asked: StreamCommand = { type: "PlanStream", intent: "Sell books", plan: oneStep, autonomy: "T3" };
    await app.store.transaction((tx) => handleCommand(app, tx, fromOwner("asked"), stream, asked));
    await runUntilIdle(app);
    const { body } = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));

    expect(body).toContain(
      "- Risk tier: T3. `.env.production is T3.`\n- The request lets a change of up to T3 into the trunk by itself.\n- Review by another model: approved at round 1.\n\nWhat it cost:",
    );
  });

  it("speaks of the change as it was last assessed: what was said of an earlier one does not count", async () => {
    const app = testApplication({ policy: REVIEWED_POLICY });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await tell(app, stream, { type: "AuthorizeStream" });
    const earlier = await historyOf(app, stream);
    const assessedAgain: StreamEvent = {
      type: "ChangeAssessed",
      head: app.world.trunk,
      tier: "T1",
      because: "README.md is `T1`.",
      files: 1,
      lines: 2,
    };
    const { body } = recordTextOf(RECORDED_PROJECT, stream, followedBy(earlier, assessedAgain));

    expect(body).toContain(
      "- Risk tier: T1. `README.md is 'T1'.`\n- Review by another model: none, at this tier.\n\nWhat it cost:",
    );
  });
});
