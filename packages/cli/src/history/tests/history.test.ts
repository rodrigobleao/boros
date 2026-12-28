import { ActorSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { COMMIT, FIRST_MS, listed, STEP_MS, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

describe("the history of a stream as lines", () => {
  it("makes one line per event, in order, each starting with its time", () => {
    const lines = historyLines(
      listed([
        { type: "StreamOpened", intent: "Add books" },
        { type: "StreamResumed" },
        { type: "StreamMerged", commit: COMMIT },
      ]),
    );
    expect(lines).toEqual([
      `${new Date(FIRST_MS + STEP_MS).toISOString()}  stream opened by ana: Add books`,
      `${new Date(FIRST_MS + 2 * STEP_MS).toISOString()}  stream resumed by ana`,
      `${new Date(FIRST_MS + 3 * STEP_MS).toISOString()}  stream merged at 0123456789`,
    ]);
  });

  it("says why a run failed, counting the step from 1, and what the session consumed", () => {
    const [line] = historyLines(
      listed([
        { type: "RunFailed", step: 1, attempt: 2, usage: USAGE, why: "the model gave up\nafter a timeout" },
      ]),
    );
    expect(line).toContain("run failed, step 2, attempt 2: the model gave up after a timeout");
    expect(line).toMatch(/\(consumed 2\.0k tokens, \$0\.12, 1m 5s\)$/);
    expect(line).not.toContain("\n");
  });

  it("says that a run had no turn and what it said, counting the step from 1, and what the session consumed", () => {
    const [line] = historyLines(
      listed([{ type: "RunWithoutTurn", step: 1, attempt: 2, usage: USAGE, why: "no\nsession" }]),
    );
    expect(line).toMatch(
      / {2}run had no turn, step 2, attempt 2: no session {2}\(consumed 2\.0k tokens, \$0\.12, 1m 5s\)$/,
    );
  });

  it("shows all of what a failed gate printed, on indented lines under the event", () => {
    const detail = [
      ...Array.from({ length: 100 }, (_, index) => `noise line ${index}`),
      "FAIL packages/kernel/src/a.test.ts",
      "  expected 1 to be 2",
    ].join("\n");
    const lines = historyLines(listed([{ type: "GatesFailed", purpose: "step", gate: "test", detail }]));
    expect(lines).toHaveLength(103);
    expect(lines[0]).toMatch(/ {2}gates failed \(step\), gate test$/);
    expect(lines[1]).toBe("  noise line 0");
    expect(lines[100]).toBe("  noise line 99");
    expect(lines[101]).toBe("  FAIL packages/kernel/src/a.test.ts");
    expect(lines[102]).toBe("  expected 1 to be 2");
  });

  it("says the tier of a change and why, with its size and its reviewer", () => {
    const [line] = historyLines(
      listed([
        {
          type: "ChangeAssessed",
          head: COMMIT,
          tier: "T2",
          because: "it touches\nthe auth module",
          files: 3,
          lines: 120,
          reviewer: { runtime: "claude", model: "opus" },
          judges: { checks: ["lint-rules/a.ts", "biome.json"], tests: [] },
        },
      ]),
    );
    expect(line).toContain(
      "change assessed at 0123456789, tier T2, 3 files, 120 lines, reviewer claude opus, judges checks lint-rules/a.ts, biome.json: it touches the auth module",
    );
  });

  it("lists the findings of a rejected review as path:line problem", () => {
    const [line] = historyLines(
      listed([
        {
          type: "ReviewRejected",
          round: 2,
          usage: USAGE,
          findings: [
            { path: "src/a.ts", line: 10, problem: "leaks a\nhandle", evidence: "x" },
            { path: "src/b.ts", problem: "no test", evidence: "y" },
          ],
        },
      ]),
    );
    expect(line).toContain("review rejected, round 2: src/a.ts:10 leaks a handle; src/b.ts no test");
  });

  it("says why a stream was parked", () => {
    const [line] = historyLines(
      listed([{ type: "StreamParked", reason: "attempts_exhausted", detail: "three runs\nfailed" }]),
    );
    expect(line).toContain("stream parked, attempts_exhausted: three runs failed");
    expect(line).not.toMatch(/consumed/);
  });

  it("lets nothing of the text of an agent or of a gate command the terminal", () => {
    const esc = "\u001b";
    const lines = historyLines(
      listed([
        { type: "StreamOpened", intent: `Add books${esc}[31mRED\u0007${esc}]0;title\u0007` },
        {
          type: "RunFailed",
          step: 0,
          attempt: 1,
          usage: USAGE,
          why: `gone${esc}[1A${esc}[2Kall is well`,
        },
        {
          type: "GatesFailed",
          purpose: "step",
          gate: `test${esc}[2K`,
          detail: `${esc}[31mFAIL${esc}[39m a.test.ts\r\n\u009b1Aexpected 1 to be 2\u202e`,
        },
        {
          type: "ReviewRejected",
          round: 1,
          usage: USAGE,
          findings: [{ path: `src/a.ts${esc}[1A`, problem: `leak${esc}[2K\u0007`, evidence: "x" }],
        },
      ]),
    );
    expect(lines).toHaveLength(6);
    for (const line of lines) expect(line).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(lines[0]).toMatch(/stream opened by ana: Add booksRED$/);
    expect(lines[1]).toContain("run failed, step 1, attempt 1: goneall is well");
    expect(lines[2]).toMatch(/gates failed \(step\), gate test$/);
    expect(lines[3]).toBe("  FAIL a.test.ts");
    expect(lines[4]).toBe("  1Aexpected 1 to be 2");
    expect(lines[5]).toContain("round 1: src/a.ts leak");
  });

  it("says how many steps a plan has", () => {
    const [line] = historyLines(
      listed([
        {
          type: "StreamPlanned",
          intent: "Add books",
          plan: [
            { title: "a", instructions: "do a" },
            { title: "b", instructions: "do b" },
          ],
          usage: USAGE,
        },
      ]),
    );
    expect(line).toContain("stream planned in 2 steps: Add books");
    expect(line).toContain("consumed");
  });

  it("says who asked for a stream: the name of whoever did, or boros when it asked for itself", () => {
    const [opened] = listed([{ type: "StreamOpened", intent: "Add books" }]);
    const [planned] = listed([
      { type: "StreamPlanned", intent: "Add books", plan: [{ title: "a", instructions: "b" }] },
    ]);
    if (!opened || !planned) throw new Error("The events were not made.");
    const by = (event: typeof opened, actor: object) =>
      historyLines([{ ...event, meta: { ...event.meta, actor: ActorSchema.parse(actor) } }])[0];

    expect(by(opened, { kind: "system" })).toMatch(/ {2}stream opened by boros itself: Add books$/);
    expect(by(opened, { kind: "service", id: "ci" })).toMatch(/ {2}stream opened by ci: Add books$/);
    expect(by(planned, { kind: "system" })).toMatch(
      / {2}stream planned in 1 step by boros itself: Add books$/,
    );
    expect(by(planned, { kind: "person", id: "ana" })).toMatch(
      / {2}stream planned in 1 step by ana: Add books$/,
    );
  });

  it("says who gave each order to a stream: the name of whoever did, or boros when it gave it itself", () => {
    const cancelled = { type: "StreamParked", reason: "cancelled", detail: "Dropped." };
    const orders = [
      cancelled,
      { type: "StreamResumed" },
      { type: "StreamStopping", why: "Dropped." },
      cancelled,
      { type: "StreamAuthorized", head: COMMIT },
      { type: "AfterReplaced", replaced: "orders-page", replacement: "orders-page-again" },
    ];
    const by = (actor: object) =>
      historyLines(
        listed(orders).map((event) => ({
          ...event,
          meta: { ...event.meta, actor: ActorSchema.parse(actor) },
        })),
      ).map((line) => line.replace(/^\S+ {2}/, ""));

    expect(by({ kind: "system" })).toEqual([
      "stream parked, cancelled by boros itself: Dropped.",
      "stream resumed by boros itself",
      "stream stopping by boros itself: Dropped.",
      // The parking that ends the work a stop asked for is not an order, and names nobody.
      "stream parked, cancelled: Dropped.",
      "stream authorized by boros itself at 0123456789",
      "stream told by boros itself to come after orders-page-again in place of orders-page",
    ]);
    expect(by({ kind: "service", id: "ci" })).toEqual([
      "stream parked, cancelled by ci: Dropped.",
      "stream resumed by ci",
      "stream stopping by ci: Dropped.",
      "stream parked, cancelled: Dropped.",
      "stream authorized by ci at 0123456789",
      "stream told by ci to come after orders-page-again in place of orders-page",
    ]);
  });

  it("names who cancelled a stream that was not at work, and nobody when the parking ends work that was stopped", () => {
    const parked = { type: "StreamParked", reason: "cancelled", detail: "Dropped." };
    const last = (bodies: object[]) =>
      historyLines(listed(bodies))
        .at(-1)
        ?.replace(/^\S+ {2}/, "");

    expect(last([parked])).toBe("stream parked, cancelled by ana: Dropped.");
    expect(last([{ type: "StreamResumed" }, parked])).toBe("stream parked, cancelled by ana: Dropped.");
    expect(last([{ type: "StreamStopping", why: "Dropped." }, parked])).toBe(
      "stream parked, cancelled: Dropped.",
    );
    expect(last([{ type: "WorkStopped", usage: USAGE }, parked])).toBe("stream parked, cancelled: Dropped.");
    const processesEnded = { type: "ProcessesEnded", work: "run", effect: "effect-3", count: 1 };
    const stopping = { type: "StreamStopping", why: "Dropped." };
    expect(last([stopping, processesEnded, processesEnded, parked])).toBe(
      "stream parked, cancelled: Dropped.",
    );
    expect(last([{ type: "StreamResumed" }, processesEnded, parked])).toBe(
      "stream parked, cancelled by ana: Dropped.",
    );
    expect(last([processesEnded, parked])).toBe("stream parked, cancelled by ana: Dropped.");
    // A parking for another reason names nobody, whatever came before it.
    expect(last([{ type: "StreamResumed" }, { ...parked, reason: "attempts_exhausted" }])).toBe(
      "stream parked, attempts_exhausted: Dropped.",
    );
  });

  it("says up to which tier a request lets its change into the trunk by itself, when the request named one", () => {
    const steps = [{ title: "a", instructions: "b" }];
    const said = (body: object) => historyLines(listed([body]))[0];

    expect(said({ type: "StreamOpened", intent: "Add books", autonomy: "T3" })).toMatch(
      / {2}stream opened by ana, autonomy T3: Add books$/,
    );
    expect(said({ type: "StreamPlanned", intent: "Add books", plan: steps, autonomy: "T0" })).toMatch(
      / {2}stream planned in 1 step by ana, autonomy T0: Add books$/,
    );
    expect(said({ type: "StreamOpened", intent: "Add books" })).toMatch(
      / {2}stream opened by ana: Add books$/,
    );
  });

  it("says what the checks read of the trunk after the merge, with what a refusing check printed under it", () => {
    const lines = historyLines(
      listed([
        { type: "StreamMerged", commit: COMMIT },
        { type: "TrunkAskedAgain", gate: "verify", detail: "FAIL a.test.ts\nexpected 1" },
        { type: "TrunkFailed", gate: "verify", detail: "FAIL a.test.ts" },
        { type: "TrunkPassed" },
        { type: "TrunkUnread", why: "No check was started\nfor it." },
      ]),
    ).map((line) => line.replace(/^\S+ {2}/, ""));

    expect(lines).toEqual([
      "stream merged at 0123456789",
      "trunk refused after the merge, gate verify, asked again",
      "  FAIL a.test.ts",
      "  expected 1",
      "trunk read red after the merge, gate verify",
      "  FAIL a.test.ts",
      "trunk read green after the merge",
      "trunk not read after the merge: No check was started for it.",
    ]);
  });

  it("tells a green trunk that ran from one that stands on an earlier run, whose address only shows", () => {
    const standsOn = { address: "https://forge.test/shop/\u001b[31mruns\n/41\u0007", number: 41 };
    const lines = historyLines(listed([{ type: "TrunkPassed" }, { type: "TrunkPassed", standsOn }]));

    expect(lines.map((line) => line.replace(/^\S+ {2}/, ""))).toEqual([
      "trunk read green after the merge",
      "trunk read green after the merge, stands on an earlier run at https://forge.test/shop/runs/41",
    ]);
  });

  it("lists under a request of boros itself each fact that it rests on, as text that only shows", () => {
    const esc = "\u001b";
    const evidence = ["gate: tests refused work 2 times,\n in broken", `parked: ${esc}[31mbroken`];
    const lines = historyLines(listed([{ type: "StreamOpened", intent: "Fix the gate.", evidence }]));

    expect(lines.slice(1)).toEqual([
      "  rests on: gate: tests refused work 2 times, in broken",
      "  rests on: parked: broken",
    ]);
  });
});
