import {
  type GateOutcome,
  MAX_GATE_DETAIL_CHARS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  type StreamEvent,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { ChecksWithTrunkReadApart, PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { DONE } from "../../testing/endings.ts";
import { FakeWorld, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { checksWithTrunkAnswers } from "../../testing/trunk-answers.ts";
import type { GateRefusal, RemoteChecks } from "../remote-checks.ts";

const HEADING = "The check mutation at the remote ended as failure. https://forge.test/runs/7\n";
const END = "\n3 wrong changes went unnoticed";
const GAP_MARK = "[what came between is not shown]\n";

function writeDetailOf(chars: number): string {
  const detail = `${HEADING}${"x".repeat(chars - HEADING.length - END.length)}${END}`;
  expect(detail).toHaveLength(chars);
  return detail;
}

const refusalOf = (chars: number): GateRefusal => ({
  kind: "failed",
  gate: "mutation",
  detail: writeDetailOf(chars),
});

const LONGEST = refusalOf(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
const TOO_LONG = refusalOf(MAX_REMOTE_REFUSAL_DETAIL_CHARS + 1);
const keptOfTooLong = `${HEADING}${GAP_MARK}${"x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS - HEADING.length - GAP_MARK.length - END.length)}${END}`;

type Parts = { readonly world: FakeWorld; readonly checks: RemoteChecks };

async function deliverOneStep({ world, checks }: Parts) {
  world.onRun = ({ workspace: { path } }) => {
    world.memory.write(path, "prices.txt", `written by the run ${world.requests.length}`);
    return DONE;
  };
  const app = testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE, world, checks });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  const events = (await historyOf(app, stream)).map(({ body }) => body);
  return { events, briefOfLastRun: world.requests.at(-1)?.brief };
}

async function deliverChangeRefusedOnceByRemote(refusal: GateOutcome) {
  const checks = new ChecksWithTrunkReadApart();
  checks.onChecks = () => (checks.judged.length === 1 ? refusal : { kind: "passed" });
  return deliverOneStep({ world: new FakeWorld(), checks });
}

const detailsOf = (events: readonly StreamEvent[], type: "GatesFailed" | "TrunkFailed") =>
  events.flatMap((event) => (event.type === type ? [event.detail] : []));

describe("a change that the checks at the remote refused with more than a gate of this machine may tell", () => {
  it.each([
    ["whole when it is one character longer than that", refusalOf(MAX_GATE_DETAIL_CHARS + 1)],
    ["whole when it is as long as the remote may tell", LONGEST],
  ])("keeps it in the log, and the brief of the next run holds it, %s", async (_how, refusal) => {
    const { events, briefOfLastRun } = await deliverChangeRefusedOnceByRemote(refusal);

    expect(detailsOf(events, "GatesFailed")).toEqual([refusal.detail]);
    expect(briefOfLastRun?.opening).toContain(refusal.detail);
    expect(briefOfLastRun?.followUp).toContain(refusal.detail);
  });

  it("keeps its first line and its end when it is longer than the remote may tell, and so does the brief", async () => {
    const { events, briefOfLastRun } = await deliverChangeRefusedOnceByRemote(TOO_LONG);

    expect(keptOfTooLong).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(detailsOf(events, "GatesFailed")).toEqual([keptOfTooLong]);
    expect(briefOfLastRun?.opening).toContain(keptOfTooLong);
  });
});

describe("a trunk that the checks at the remote refused with more than a gate of this machine may tell", () => {
  it.each([
    ["whole when it is as long as the remote may tell", LONGEST, LONGEST.detail],
    ["by its first line and its end when it is longer", TOO_LONG, keptOfTooLong],
  ])("keeps it in the log %s", async (_how, refusal, kept) => {
    const world = new FakeWorld();
    const { events } = await deliverOneStep({ world, checks: checksWithTrunkAnswers(world, [refusal]) });
    expect(detailsOf(events, "TrunkFailed")).toEqual([kept]);
  });
});

describe("a gate of this machine in a project with checks at its remote", () => {
  it("is still told by its first line and its end, no longer than a gate may tell", async () => {
    const world = new FakeWorld();
    const refusal = refusalOf(MAX_GATE_DETAIL_CHARS + 1);
    world.onGates = () => (world.requests.length === 1 ? refusal : { kind: "passed" });
    const { events } = await deliverOneStep({ world, checks: new ChecksWithTrunkReadApart() });

    const [kept = "", ...others] = detailsOf(events, "GatesFailed");
    expect(others).toEqual([]);
    expect(kept).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(kept.startsWith(`${HEADING}${GAP_MARK}x`)).toBe(true);
    expect(kept.endsWith(`x${END}`)).toBe(true);
  });
});
