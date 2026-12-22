import { ProjectConfigSchema, type StoredEvent } from "@boros/application";
import { MemoryStore, testApplication } from "@boros/application/testing";
import { type StreamEvent, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { eventsOfStream, historyLines } from "./history.ts";
import { COMMIT, FIRST_MS, listed, STEP_MS, STREAM, stored, USAGE } from "./testing/stored-events.ts";

const OTHER_STREAM = StreamIdSchema.parse("elsewhere");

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
      `${new Date(FIRST_MS + STEP_MS).toISOString()}  stream opened: Add books`,
      `${new Date(FIRST_MS + 2 * STEP_MS).toISOString()}  stream resumed`,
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
          judges: { checks: ["lint-rules/a.ts"], tests: [] },
        },
      ]),
    );
    expect(line).toContain(
      "change assessed at 0123456789, tier T2, 3 files, 120 lines, reviewer claude opus, judges checks lint-rules/a.ts: it touches the auth module",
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
    expect(lines[0]).toMatch(/stream opened: Add booksRED$/);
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
});

describe("reading the history of a stream of a project", () => {
  const project = ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository: "/tmp/shop",
    trunk: "main",
  });

  async function appWith(events: StoredEvent[]) {
    const app = testApplication({ store: new MemoryStore() });
    await app.store.transaction((tx) => tx.append(events));
    return app;
  }

  it("finds the events of the stream in order", async () => {
    const events: StreamEvent[] = [{ type: "StreamOpened", intent: "Add books" }];
    const app = await appWith(events.map((body, index) => stored(body, index + 1)));
    expect(await eventsOfStream(app, project, STREAM)).toHaveLength(1);
  });

  it("does not find a stream that has no events", async () => {
    const app = await appWith([]);
    expect(await eventsOfStream(app, project, STREAM)).toBeUndefined();
  });

  it("does not find a stream of another project or of another organization", async () => {
    const body = { type: "StreamOpened", intent: "Add books" };
    const app = await appWith([
      stored(body, 1, { stream: OTHER_STREAM, project: "blog" }),
      stored(body, 1, { stream: StreamIdSchema.parse("foreign"), organization: "other" }),
    ]);
    expect(await eventsOfStream(app, project, OTHER_STREAM)).toBeUndefined();
    expect(await eventsOfStream(app, project, StreamIdSchema.parse("foreign"))).toBeUndefined();
  });
});
