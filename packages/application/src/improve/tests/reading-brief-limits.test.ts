import {
  ID_MAX_CHARS,
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_SUMMARY_CHARS,
  NO_USAGE,
} from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import type { StoredEvent } from "../../ports.ts";
import { FEWEST_USUAL_SESSIONS } from "../../reports/signals-of-costs.ts";
import { MAX_LIST_OF_STREAMS_CHARS } from "../../rounds/streams-told.ts";
import {
  DISK_FULL,
  finding,
  HOUR_MS,
  parkedStream,
  projectToRead,
  SINCE_READ,
  UNTIL_READ,
} from "../../testing/daily-readings.ts";
import { improving } from "../../testing/proposing.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened, parked, planned } from "../../testing/stored.ts";
import { takeDailyReading } from "../daily-reading.ts";
import {
  MAX_HISTORIES_CHARS,
  MAX_ROUND_OF_STREAM_CHARS,
  MAX_ROUNDS_OF_STREAM_CHARS,
} from "../reading-histories.ts";

const RUN = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake", model: "coder" } };
const LONGEST_REQUEST_CHARS = 2_000;
const SIGNALS_OF_A_KIND = 5;
const STREAMS_OF_A_SIGNAL = 5;
const LONGEST_SKILL_CHARS = 15_000;

const usage = (costMicroUsd: number) => ({ ...NO_USAGE, costMicroUsd, durationMs: 60_000, turns: 1 });
const ROOM_FOR_ID_OF_EVENT_CHARS = 12;
const longName = (name: string) => filled(name, ID_MAX_CHARS - ROOM_FOR_ID_OF_EVENT_CHARS);
const longIntent = (name: string) => filled(`Sell the ${name}. `, LONGEST_REQUEST_CHARS);

const findings = Array.from({ length: MAX_FINDINGS }, (_, index) => ({
  path: filled(`src/model-${index}`, MAX_FINDING_PATH_CHARS),
  problem: filled(`Problem ${index}.`, MAX_FINDING_CHARS),
  evidence: "It fails.",
}));
const roundsWithNoEnd = Array.from({ length: 6 }, (_, index) => [
  {
    type: "ChangeAssessed",
    head: "a".repeat(40),
    because: "It is small.",
    files: 1,
    lines: 1,
    tier: "T1",
    reviewer: { runtime: "fake" },
  },
  { type: "ReviewRejected", round: index + 1, usage: usage(0), findings },
]).flat();

const KINDS_OF_TROUBLE = ["disk", "fan", "lamp", "clock", "screen"];

function historyAtEveryLimit(name: string, detail: string, path: string, cost: number): StoredEvent[] {
  const orders = Array.from({ length: 30 }, () => [
    [SINCE_READ + 1, parked(detail, "effect_failed"), "boros"] as const,
    [SINCE_READ + HOUR_MS, { type: "StreamResumed" }] as const,
  ]).flat();
  return historyToldBy(longName(name), [
    [SINCE_READ, { ...planned(), intent: longIntent(name) }],
    ...roundsWithNoEnd.map((body) => [SINCE_READ, body] as const),
    [SINCE_READ, RUN],
    [
      SINCE_READ,
      {
        type: "GatesFailed",
        purpose: "step",
        gate: "tests",
        detail: filled(`${path} `, MAX_REMOTE_REFUSAL_DETAIL_CHARS),
      },
    ],
    [SINCE_READ, { type: "RunFailed", step: 0, attempt: 1, why: "It broke.", usage: usage(cost) }],
    ...orders,
  ]);
}

function projectAtEveryLimit(): StoredEvent[][] {
  const usual = Array.from({ length: FEWEST_USUAL_SESSIONS }, (_, index) =>
    historyToldBy(`usual-${index}`, [
      [SINCE_READ - 1, opened],
      [SINCE_READ - 1, { type: "RunFailed", step: 0, attempt: 1, why: "It broke.", usage: usage(10) }],
    ]),
  );
  const named = Array.from({ length: SIGNALS_OF_A_KIND * STREAMS_OF_A_SIGNAL }, (_, index) => {
    const kind = Math.floor(index / STREAMS_OF_A_SIGNAL);
    const detail = filled(`The ${KINDS_OF_TROUBLE[kind]} is "broken". `, MAX_SUMMARY_CHARS);
    const path = `${filled(`src/${KINDS_OF_TROUBLE[kind]}/`, 2_500)}.test.ts`;
    return historyAtEveryLimit(`named-${index}-`, detail, path, 2_000_000);
  });
  const others = Array.from({ length: 200 }, (_, index) =>
    historyToldBy(longName(`other-${index}-`), [
      [UNTIL_READ - 200 + index, { ...opened, intent: longIntent(`other ${index}`) }],
    ]),
  );
  return [...usual, ...named, ...others];
}

describe("the largest brief of a daily reading", () => {
  it("parses as a run request, with every signal, and says what was left out of each part", async () => {
    const { app, asked } = await projectToRead(projectAtEveryLimit());
    const propose = filled("Say what is behind them. ", LONGEST_SKILL_CHARS);
    await takeDailyReading({ ...app, skills: { ...app.skills, propose } }, improving());

    const [request] = asked();
    const opening = request?.brief.opening ?? "";
    expect(opening.match(/^S\d+: /gm)).toHaveLength(4 * SIGNALS_OF_A_KIND);
    expect(opening).toMatch(/\n\d+ more of the kind costly_session left out\.\n/);
    expect(opening).toContain("\n40 older than these are not shown.\n");
    expect(opening).toMatch(/\n\d+ older rounds left out, for the newest to fit\.\n/);
    expect(opening).toMatch(/\nThe history of \d+ more streams is left out, for these to fit\.\n/);
    expect(opening).toMatch(/\n\d+ older streams left out, for these to fit\.\n/);
    expect(opening).toContain(propose);
    expect(opening.length).toBeGreaterThan(200_000);
    expect(RunRequestSchema.safeParse(request).error).toBeUndefined();
    expect(RunRequestSchema.safeParse(request).data).toEqual(request);
  });
});

describe("the room of each part of the brief of a daily reading", () => {
  const openingOver = async (histories: StoredEvent[][]) => {
    const { read, asked } = await projectToRead(histories);
    await read();
    return asked()[0]?.brief.opening ?? "";
  };
  const ranAndParked = (name: string, summaries: readonly string[], detail = DISK_FULL) =>
    historyToldBy(name, [
      [SINCE_READ, planned()],
      ...summaries.flatMap((text) => [
        [SINCE_READ, RUN] as const,
        [SINCE_READ, { type: "GatesFailed", purpose: "step", gate: "tests", detail: text }] as const,
      ]),
      [SINCE_READ, parked(detail, "attempts_exhausted"), "boros"],
    ]);

  it("holds a round up to its length, and the newest rounds up to theirs", async () => {
    expect([MAX_ROUND_OF_STREAM_CHARS, MAX_ROUNDS_OF_STREAM_CHARS]).toEqual([4_000, 12_000]);
    const start =
      "1. A run of step 1 (Add the model), attempt 1, by fake/coder\nThe check tests refused the work. The end of what it printed:\n";
    const longest = "y".repeat(MAX_ROUND_OF_STREAM_CHARS - start.length);
    const three = await openingOver([ranAndParked("books", [longest, longest, longest])]);
    expect(three).not.toContain("left out, for the newest to fit");
    expect(three.split(longest)).toHaveLength(4);

    const cut = await openingOver([ranAndParked("books", [`${longest}y`, longest, longest])]);
    expect(cut).toContain(`${start}${longest.slice(0, -" [cut]".length)} [cut]\n\n2. `);

    const four = await openingOver([ranAndParked("books", ["z", longest, longest, longest])]);
    expect(four).toContain("\n\n1 older round left out, for the newest to fit.\n\n2. A run");
    expect(four.split(longest)).toHaveLength(4);
  });

  it("holds the histories and the list of streams up to theirs", async () => {
    expect([MAX_HISTORIES_CHARS, MAX_LIST_OF_STREAMS_CHARS]).toEqual([150_000, 40_000]);
    const opening = await openingOver(projectAtEveryLimit());
    const start = "The history of each stream that the signals name, in their order.\n\n";
    const [, after = ""] = opening.split(start);
    const [histories = "", rest = ""] = after.split(/\n\nThe history of \d+ more streams is left out/);
    const [first = "", second = ""] = histories.split(/(?=\n\nThe stream named-)/);
    expect(histories.length).toBeLessThanOrEqual(MAX_HISTORIES_CHARS);
    expect(histories.length + Math.max(first.length, second.length)).toBeGreaterThan(MAX_HISTORIES_CHARS);
    const lines = rest.split("\n").filter((line) => line.startsWith("- other-"));
    const list = lines.join("\n");
    expect(list.length).toBeLessThanOrEqual(MAX_LIST_OF_STREAMS_CHARS);
    expect(list.length + (lines[0]?.length ?? 0) + 1).toBeGreaterThan(MAX_LIST_OF_STREAMS_CHARS);
  });

  it("counts the breaks between the lines of the list of streams in its length", async () => {
    const intent = filled("Sell books. ", 80);
    const asked = Array.from({ length: 500 }, (_, index) =>
      historyToldBy(`asked-${index}`, [[UNTIL_READ - 500 + index, { ...opened, intent }]]),
    );
    const opening = await openingOver([parkedStream("books"), ...asked]);
    const lines = opening.split("\n").filter((line) => line.startsWith("- asked-"));
    const list = lines.join("\n");
    expect(list.length).toBeLessThanOrEqual(MAX_LIST_OF_STREAMS_CHARS);
    expect(list.length + (lines[0]?.length ?? 0) + 1).toBeGreaterThan(MAX_LIST_OF_STREAMS_CHARS);
  });

  it("lets no finding rest on a history that was left out, nor be mended by a stream that was", async () => {
    const { app, read, looks } = await projectToRead(projectAtEveryLimit());
    const everySignal = Array.from({ length: 4 * SIGNALS_OF_A_KIND }, (_, index) => `S${index + 1}`);
    const quote = "The end of what it printed:";
    const mendedBy = (stream: string) =>
      finding({ signals: everySignal, quote, mended: { kind: "stream", stream } });
    const newest = longName("other-199-");
    const oldest = longName("other-0-");
    app.world.onPropose = () => ({
      findings: [
        mendedBy(newest),
        finding({ happened: "Too late.", signals: ["S20"], quote }),
        mendedBy(oldest),
      ],
      unexplained: [],
    });
    expect((await read()).problems).toEqual([
      'The finding "Too late." was dropped: its quote is not in the history of a stream that its signals name.',
    ]);
    const [look] = await looks();
    const findings = look?.reading?.kind === "read" ? look.reading.findings : [];
    expect(findings.map(({ mended }) => mended)).toEqual([
      { kind: "stream", stream: newest },
      { kind: "none" },
    ]);
  });
});
