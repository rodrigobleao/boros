import { MS_PER_DAY, MS_PER_MINUTE, type Policy } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import { takeDailyReading } from "../improve/daily-reading.ts";
import type { StoredEvent } from "../ports.ts";
import type { Look } from "../reports/look.ts";
import { type HandClock, handClock } from "./clocks.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "./fakes.ts";
import { improving } from "./proposing.ts";
import { historyToldBy } from "./signals.ts";
import { opened, parked } from "./stored.ts";

export const HOUR_MS = 60 * MS_PER_MINUTE;
export const UNTIL_READ = Date.parse("2026-12-27T07:00:00.000Z");
export const SINCE_READ = UNTIL_READ - MS_PER_DAY;

export const DISK_FULL = "The disk of the machine is full.";

export const parkedStream = (
  name: string,
  parkedAt = SINCE_READ + HOUR_MS,
  detail = DISK_FULL,
  reason = "effect_failed",
) =>
  historyToldBy(name, [
    [parkedAt - HOUR_MS, { ...opened, intent: `Sell the ${name}` }],
    [parkedAt, parked(detail, reason), "boros"],
  ]);

export const finding = (told: object = {}) => ({
  signals: ["S1"],
  happened: "A stream was parked.",
  quote: DISK_FULL,
  cause: "Old workspaces filled the disk.",
  certainty: "certain",
  belongsTo: "outside",
  mended: { kind: "none" },
  proposal: { change: "The disk has room.", size: "small", number: "times of S1, to 0" },
  mayBeWrong: "Nobody measured the disk.",
  ...told,
});

export type ProjectRead = {
  readonly app: TestApplication;
  readonly clock: HandClock;
  readonly read: () => ReturnType<typeof takeDailyReading>;
  readonly tell: (...histories: readonly StoredEvent[][]) => Promise<void>;
  readonly asked: () => RunRequest[];
  readonly looks: () => Promise<Look[]>;
};

export const looksRecordedIn = (app: Pick<TestApplication, "store">): Promise<Look[]> =>
  app.store.transaction((tx) =>
    tx.looksOf({ organization: TEST_PROJECT.organization, project: TEST_PROJECT.id }),
  );

export async function projectToRead(
  histories: readonly StoredEvent[][],
  findings: readonly unknown[] = [],
  { improve = {}, policy = TEST_POLICY }: { improve?: object; policy?: Policy } = {},
): Promise<ProjectRead> {
  const project = improving(improve);
  const clock = handClock(UNTIL_READ);
  const app = testApplication({ project, clock, policy });
  const tell = (...told: readonly StoredEvent[][]) => app.store.transaction((tx) => tx.append(told.flat()));
  await tell(...histories);
  app.world.onPropose = () => ({ findings, unexplained: [] });
  return {
    app,
    clock,
    tell,
    read: () => takeDailyReading(app, project),
    asked: () => app.world.requests.filter(({ purpose }) => purpose === "propose"),
    looks: () => looksRecordedIn(app),
  };
}
