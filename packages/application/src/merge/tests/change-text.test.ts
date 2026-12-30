import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { openOwn } from "../../testing/own.ts";
import {
  asking,
  FINDING,
  plainLog,
  RECORDED_PROJECT,
  REVIEWED_POLICY,
  riskyChange,
} from "../../testing/record-logs.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { recordTextOf } from "../change-text.ts";

const PLAIN_BODY = [
  "boros takes the stream `stream-1` into the trunk with this change. This is its record: nobody approves it here, and what judged it is said below.",
  "",
  "What was asked:",
  "",
  "    Sell books",
  "",
  "The steps:",
  "",
  "1. `Add the model`",
  "2. `Add the endpoint`",
  "",
  "What judged it:",
  "",
  "- The gates of the project that passed at the commit 0000000000000000000000000000000000000003: `tests`.",
  "- Risk tier: T1. `src/stream-1.ts is T1.`",
  "- Review by another model: none, at this tier.",
  "",
  "What it cost:",
  "",
  "- Sessions of an agent: 2",
  "- Tokens: 2200",
].join("\n");

describe("the text of the record of a change", () => {
  it("says what was asked, the steps, what judged the change and what it cost, and is the same for the same log", async () => {
    const history = await plainLog();

    expect(recordTextOf(RECORDED_PROJECT, stream, history)).toEqual({
      title: "Sell books",
      body: PLAIN_BODY,
    });
    expect(recordTextOf(RECORDED_PROJECT, stream, await plainLog())).toEqual(
      recordTextOf(RECORDED_PROJECT, stream, history),
    );
  });

  it("says nothing of a plan, a tier or a review for a log that holds none", () => {
    expect(recordTextOf(RECORDED_PROJECT, stream, [])).toEqual({
      title: "The stream stream-1",
      body: [
        "boros takes the stream `stream-1` into the trunk with this change. This is its record: nobody approves it here, and what judged it is said below.",
        "",
        "What was asked:",
        "",
        "    ",
        "",
        "The steps:",
        "",
        "",
        "What judged it:",
        "",
        "- The gates of the project: passed.",
        "",
        "What it cost:",
        "",
        "- Sessions of an agent: 0",
        "- Tokens: 0",
      ].join("\n"),
    });
  });
});

describe("the record of a change that boros asked for by itself", () => {
  it("is made like any other, and says that nobody asked for it and how many facts it rests on, never the facts", async () => {
    const app = testApplication({});
    const facts = [
      "review: 1 findings in src/a.ts, in books. The first: @ana broke it.",
      "parked: books, effect_failed. /home/ana",
    ];
    await openOwn(app, stream, facts, "Make the tests pass.");
    await runUntilIdle(app);
    const record = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));

    expect(record).toEqual({
      title: "Make the tests pass.",
      body: [
        "boros takes the stream `stream-1` into the trunk with this change. This is its record: nobody approves it here, and what judged it is said below.",
        "",
        "What was asked:",
        "",
        "    Make the tests pass.",
        "",
        "boros asked for this by itself, from what it measured in the work of the project: 2 facts, which are in its log.",
        "",
        "The steps:",
        "",
        "1. `Do the work`",
        "",
        "What judged it:",
        "",
        "- The gates of the project that passed at the commit 0000000000000000000000000000000000000001: `tests`.",
        "- Risk tier: T1. `src/stream-1.ts is T1.`",
        "- Review by another model: approved at round 1.",
        "",
        "What it cost:",
        "",
        "- Sessions of an agent: 3",
        "- Tokens: 3300",
      ].join("\n"),
    });
  });
});

describe("the title of the record of a change", () => {
  it("is the first line of what was asked, without what ends a line", async () => {
    const history = asking(await plainLog(), "\n  Sell books \r\n\r\nAnd music, later.");

    expect(recordTextOf(RECORDED_PROJECT, stream, history).title).toBe("Sell books");
  });

  it("is cut where a title would be too long, and whole up to there", async () => {
    const history = await plainLog();
    const fits = "t".repeat(120);

    expect(recordTextOf(RECORDED_PROJECT, stream, asking(history, fits)).title).toBe(fits);
    expect(recordTextOf(RECORDED_PROJECT, stream, asking(history, `${fits}t`)).title).toBe(
      `${"t".repeat(114)} [cut]`,
    );
  });

  it("is the name of the stream when what was asked is blank", async () => {
    const history = asking(await plainLog(), " \n ");

    expect(recordTextOf(RECORDED_PROJECT, stream, history).title).toBe("The stream stream-1");
  });
});

describe("what a record repeats of words that boros did not choose", () => {
  it("shows what was asked letter by letter, so nothing in it calls a person or closes an issue", async () => {
    const asked = "Sell books\r\n\r\nAs @ana said. Closes #5\r\n- [ ] `and music`  ";
    const { body } = recordTextOf(RECORDED_PROJECT, stream, asking(await plainLog(), asked));

    expect(body).toContain(
      "What was asked:\n\n    Sell books\n    \n    As @ana said. Closes #5\n    - [ ] `and music`\n\nThe steps:",
    );
    expect(body).not.toContain("\r");
  });

  it("cuts what was asked where it would be a page, and keeps it whole up to there", async () => {
    const history = await plainLog();
    const fits = "a".repeat(1_500);

    expect(recordTextOf(RECORDED_PROJECT, stream, asking(history, fits)).body).toContain(
      `    ${fits}\n\nThe steps:`,
    );
    expect(recordTextOf(RECORDED_PROJECT, stream, asking(history, `${fits}a`)).body).toContain(
      `    ${"a".repeat(1_494)} [cut]\n\nThe steps:`,
    );
  });

  it("shows the title of a step on one line, letter by letter", async () => {
    const titles = ["Add `the model`\nfor @ana", "Add the endpoint"];
    const { body } = recordTextOf(RECORDED_PROJECT, stream, asking(await plainLog(), "Sell books", titles));

    expect(body).toContain(
      "The steps:\n\n1. `Add 'the model' for @ana`\n2. `Add the endpoint`\n\nWhat judged it:",
    );
  });

  it("holds nothing of what a gate printed, of what a reviewer wrote, or of who asked", async () => {
    const app = testApplication({ policy: REVIEWED_POLICY });
    app.world.onChange = riskyChange;
    app.world.onGates = () =>
      app.world.rounds.length === 1
        ? { kind: "failed", gate: "tests", detail: "FAIL /home/someone/shop/store.test.ts" }
        : { kind: "passed" };
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { verdict: "reject", findings: [FINDING] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const history = await historyOf(app, stream);
    const { body } = recordTextOf(RECORDED_PROJECT, stream, history);

    // The log holds all of it, and who asked is ana.
    const log = JSON.stringify(history);
    for (const kept of ["/home/someone", "rounded", "priceOf", '"id":"ana"']) expect(log).toContain(kept);
    expect(body).not.toContain("/home/someone");
    expect(body).not.toContain("rounded");
    expect(body).not.toContain("priceOf");
    expect(body).not.toContain("ana");
  });

  it("names once each gate that was asked again, in the order they first refused", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 3 } });
    const app = testApplication({ policy });
    const refusing = ["tests", "lint", "tests"];
    app.world.onGates = () => {
      const gate = refusing.shift();
      return gate === undefined ? { kind: "passed" } : { kind: "failed", gate, detail: "flaky" };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const lines = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream))?.body.split("\n");
    expect(lines).toContain("- Asked again after a refusal that did not repeat: `tests`, `lint`.");
  });
});
