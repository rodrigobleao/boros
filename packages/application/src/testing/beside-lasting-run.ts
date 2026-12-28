import { StreamIdSchema } from "@boros/kernel";
import { expect } from "vitest";
import { workUntilTold } from "../service/front.ts";
import type { HandClock } from "./clocks.ts";
import type { FakeEnding, TestApplication } from "./fakes.ts";
import { runPastPauses } from "./pauses.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, until } from "./requests.ts";
import { handWakeTimers } from "./wake-timers.ts";

export const lasting = StreamIdSchema.parse("lasting");

export const failToReachRemote = () => {
  throw new Error("The remote did not answer.");
};

export function handNews() {
  let next = Promise.withResolvers<void>();
  const raise = () => {
    next.resolve();
    next = Promise.withResolvers();
  };
  return { asked: () => next.promise, raise };
}

export async function workBesideLastingRun(app: TestApplication, clock: HandClock) {
  const lastingRun = Promise.withResolvers<FakeEnding>();
  const { onRun } = app.world;
  app.world.onRun = (request) => (request.workspace.stream === lasting ? lastingRun.promise : onRun(request));
  await plan(app, lasting, oneStep);
  const timers = handWakeTimers(clock);
  const news = handNews();
  const { startWakeTimer } = timers;
  const working = workUntilTold(app, {
    before: () => {},
    wait: () => false,
    asked: news.asked,
    startWakeTimer,
  });
  await until(() => app.world.log.includes("run lasting step 0 attempt 1"));
  await letWorkSettle();
  const lookAgain = async () => {
    news.raise();
    await letWorkSettle();
  };
  const letTimePass = async (ms: number) => {
    timers.letTimePass(ms);
    await letWorkSettle();
  };
  const endLastingRun = async () => {
    lastingRun.resolve({ kind: "succeeded", summary: "done" });
    await working;
  };
  return { timers, lookAgain, letTimePass, endLastingRun };
}

export async function stopStreamOutsideItsWork(app: TestApplication, clock: HandClock) {
  app.world.onIntegrate = failToReachRemote;
  await plan(app, stream, oneStep);
  await runPastPauses(app, clock);
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
}
