import { ActorIdSchema, BYTES_PER_MEGABYTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { askForWork } from "./front.ts";
import { explainPlacesOpenNow } from "./places-now.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { directoryOf, TEST_POLICY, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { FakeMachineGauge } from "./testing/machine-gauge.ts";
import { letWorkSettle, oneStep, plan } from "./testing/requests.ts";
import {
  applicationWhoseRunsWait,
  policyWatchingMachine,
  TurningMachineGauge,
} from "./testing/watched-machine.ts";

const [first, second, third, fourth] = [
  StreamIdSchema.parse("stream-1"),
  StreamIdSchema.parse("stream-2"),
  StreamIdSchema.parse("stream-3"),
  StreamIdSchema.parse("stream-4"),
];
const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
const OWNER_OF_BLOG = { project: BLOG, actor: { kind: "person", id: ActorIdSchema.parse("ana") } } as const;

async function whyWith(load: number, freeMegabytes: number): Promise<string> {
  const machineGauge = new FakeMachineGauge(load, freeMegabytes * BYTES_PER_MEGABYTE);
  const app = testApplication({ policy: policyWatchingMachine(2, 5), machineGauge });
  return (await explainPlacesOpenNow(app)).why;
}

describe("the places open now, and why", () => {
  it("are the highest number when the policy sets no limit, and the machine is not read", async () => {
    const machineGauge = new TurningMachineGauge();
    machineGauge.turns.silent();
    expect(await explainPlacesOpenNow(testApplication({ policy: TEST_POLICY, machineGauge }))).toEqual({
      open: 2,
      highest: 2,
      why: "The policy sets no limit on the load or the free memory of the machine, so the highest number is open.",
    });
    expect(machineGauge.reads).toBe(0);
  });

  it.each([
    [
      "underLimits",
      5,
      "The machine is within the limits of the policy: its load is about 3, and about 4000 MB of its memory are free.",
    ],
    [
      "overLoadLimit",
      2,
      "Held at 2 because the load of the machine, about 9, is over the limit of 8 of the policy.",
    ],
    [
      "underMemoryFloor",
      2,
      "Held at 2 because about 1900 MB of the memory of the machine are free, under the floor of 2000 MB of the policy.",
    ],
    [
      "silent",
      2,
      "Held at 2 because the load and the free memory of the machine could not be read. The system said nothing.",
    ],
  ] as const)("are told with what one reading of the machine found: %s", async (turn, open, why) => {
    const machineGauge = new TurningMachineGauge();
    machineGauge.turns[turn]();
    const app = testApplication({ policy: policyWatchingMachine(2, 5), machineGauge });
    expect(await explainPlacesOpenNow(app)).toEqual({ open, highest: 5, why });
    expect(machineGauge.reads).toBe(1);
  });

  it("are told on one line when the reason of a failed reading spans several", async () => {
    const machineGauge = new FakeMachineGauge();
    machineGauge.failing = "Command failed: vm_stat\n  no such file\n";
    const app = testApplication({ policy: policyWatchingMachine(1, 2), machineGauge });
    expect((await explainPlacesOpenNow(app)).why).toBe(
      "Held at 1 because the load and the free memory of the machine could not be read. Command failed: vm_stat no such file",
    );
  });

  it("are told in the same words while the reading barely moves", async () => {
    expect(await whyWith(3.1, 3_950)).toBe(await whyWith(3.9, 3_901));
    expect(await whyWith(8.1, 4_000)).toBe(await whyWith(8.9, 3_000));
    expect(await whyWith(3, 1_910)).toBe(await whyWith(4, 1_990));
  });

  it("are told with numbers that never contradict the limit they are held to", async () => {
    expect(await whyWith(8.01, 4_000)).toContain("about 9, is over the limit of 8 ");
    expect(await whyWith(7.99, 2_001)).toContain("its load is about 7, and about 2100 MB ");
    expect(await whyWith(3, 1_999.9)).toContain("about 1900 MB of the memory of the machine are free");
  });
});

describe("the places held now, when the machine turns over a limit", () => {
  it("are those of the work under way of every project, and not of a stream that waits", async () => {
    const { app: ofShop, machineGauge, work } = applicationWhoseRunsWait(policyWatchingMachine(1, 4));
    const app = { ...ofShop, projects: directoryOf(TEST_PROJECT, BLOG) };
    await plan(app, first, oneStep);
    for (const stream of [second, third]) {
      await askForWork(app, OWNER_OF_BLOG, { intent: "Write posts", stream, steps: oneStep });
    }
    const working = runUntilIdle(app, work.asked);
    await letWorkSettle();
    expect(work.started).toEqual([first, second, third]);
    await plan(app, fourth, oneStep);

    machineGauge.turns.overLoadLimit();
    expect(await explainPlacesOpenNow(app)).toEqual({
      open: 3,
      highest: 4,
      why: "Held at 3 because the load of the machine, about 9, is over the limit of 8 of the policy.",
    });

    work.endWorkOf(first);
    await letWorkSettle();
    expect((await explainPlacesOpenNow(app)).open).toBe(2);

    machineGauge.turns.underLimits();
    expect((await explainPlacesOpenNow(app)).open).toBe(4);
    work.askForAnotherPass();
    await letWorkSettle();
    for (const id of [second, third, fourth]) work.endWorkOf(id);
    await working;
  });
});
