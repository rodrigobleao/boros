import { describe, expect, it } from "vitest";
import { MAX_GATE_NAME_CHARS, MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { MAX_REMOTE_REFUSAL_DETAIL_CHARS, NO_USAGE } from "../plan/run.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { atItsLimits, filled } from "../testing/limits.ts";
import { addressed, planned, start, told } from "../testing/telling.ts";
import { apply } from "../testing/walk.ts";

const SAID = { gate: "install", detail: "The program ended before it said anything." };
const setupCouldNotRun = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "setup_could_not_run", ...SAID },
  usage: NO_USAGE,
};

function isReportRead(part: object): boolean {
  const outcome = { ...setupCouldNotRun.outcome, ...part };
  return StreamCommandSchema.safeParse({ ...setupCouldNotRun, ask: 1, outcome }).success;
}

function isEventRead(part: object): boolean {
  const event = { type: "SetupCouldNotRun", step: 0, attempt: 1, ...SAID, ...part };
  return StreamEventSchema.safeParse(event).success;
}

describe("what the park of a setup that could not run says", () => {
  const HEADING = "The setup command install could not run: ";
  const ROOM = MAX_SUMMARY_CHARS - HEADING.length;
  const running = told(TEST_POLICY, planned(), start).after;
  const parkOf = (detail: string) => {
    const outcome = { ...setupCouldNotRun.outcome, detail };
    return told(TEST_POLICY, running, { ...setupCouldNotRun, outcome }).events[1];
  };

  it.each([
    { how: "one character less than fits", length: ROOM - 1 },
    { how: "as much as fits", length: ROOM },
  ])("is the name of the command and all of what was reported, when that is $how", ({ length }) => {
    const detail = `${"x".repeat(length - 1)}!`;
    expect(parkOf(detail)).toMatchObject({ detail: `${HEADING}${detail}` });
  });

  it("is cut at its end, and only by what does not fit", () => {
    expect(parkOf(`first${"x".repeat(ROOM - 5)}!`)).toMatchObject({
      detail: `${HEADING}first${"x".repeat(ROOM - 5)}`,
    });
  });

  it("names the command and begins as the report did when both are as long as they may be, and is read again so", () => {
    const longest = atItsLimits(addressed(running, setupCouldNotRun));
    const gate = filled(SAID.gate, MAX_GATE_NAME_CHARS);
    const detail = filled(SAID.detail, MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(longest).toMatchObject({ outcome: { kind: "setup_could_not_run", gate, detail } });
    const { events } = apply(running, longest, TEST_POLICY);
    expect(events).toEqual([
      { type: "SetupCouldNotRun", step: 0, attempt: 1, gate, detail },
      {
        type: "StreamParked",
        reason: "could_not_run",
        detail: `The setup command ${gate} could not run: ${detail}`.slice(0, MAX_SUMMARY_CHARS),
      },
    ]);
    for (const event of events) expect(StreamEventSchema.parse(event)).toEqual(event);
  });

  it.each([
    { of: "the report", isRead: (part: object) => isReportRead(part) },
    { of: "the event", isRead: (part: object) => isEventRead(part) },
  ])("holds the command and the detail of $of to the limits of a refusal", ({ isRead }) => {
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS) })).toBe(true);
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS + 1) })).toBe(false);
    expect(isRead({ gate: undefined })).toBe(false);
    expect(isRead({ detail: "x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS) })).toBe(true);
    expect(isRead({ detail: "x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS + 1) })).toBe(false);
    expect(isRead({ detail: undefined })).toBe(false);
  });

  it("is of an event that says its step and its attempt", () => {
    expect(isEventRead({})).toBe(true);
    expect(isEventRead({ step: undefined })).toBe(false);
    expect(isEventRead({ attempt: undefined })).toBe(false);
  });
});
