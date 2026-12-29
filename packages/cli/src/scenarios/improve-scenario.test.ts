import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type Clock, type ProjectConfig, ProjectConfigSchema, summaryOver } from "@boros/application";
import { finding, handClock } from "@boros/application/testing";
import { MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import { PROPOSALS_VARIABLE } from "@boros/runtime-scripted";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, type Request, submit, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import { summaryLines } from "../reports/summary.ts";
import {
  installTestProject,
  requestOf,
  type TestInstallation,
  withoutReplan,
} from "../testing/installation.ts";

const TIMEOUT_MS = 120_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const WORDS_OF_PARK = "The scripted analyst stops a work whose step used every try.";
const CAUSE = "The step writes a word that the gate refuses.";
const ANSWER = JSON.stringify({
  findings: [finding({ quote: WORDS_OF_PARK, cause: CAUSE, belongsTo: "request" })],
  unexplained: [],
});

const NOON = Date.parse("2026-12-26T12:00:00.000Z");
const READING_SHOWN = [
  "daily readings:",
  "  2026-12-26T07:00:00.000Z to 2026-12-27T07:00:00.000Z  1 new signal, 0 known, 1 finding",
  `    - cause, certain, in the request: ${CAUSE}  (broken)`,
  "      what happened: A stream was parked.",
  `      quote: ${WORDS_OF_PARK}`,
  "      proposal, a small change: The disk has room.",
  "      number that should move: times of S1, to 0",
  "      why it may be wrong: Nobody measured the disk.",
];

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

async function workOn(project: ProjectConfig, clock: Clock, request?: Request) {
  const app = { ...compose({ ...withoutReplan(installed), project }), clock };
  try {
    if (request) await submit(app, project, request);
    await work(app, installed.dataDir);
    const summary = summaryLines(await summaryOver(app, project, 1));
    const readings = summary.slice(
      summary.findIndex((line) => line.startsWith("daily readings:")),
      summary.findIndex((line) => line.startsWith("reached the trunk:")),
    );
    return { streams: await overview(app), readings };
  } finally {
    await app.store.close();
  }
}

function listRunsOfReader(): string[] {
  const folder = join(installed.dataDir, "runs", "shop");
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith("propose-")) : [];
}

describe("a project whose log holds a parked stream", () => {
  it(
    "is read by nobody until it says improve; then one reading says what is behind it and opens nothing, and no second one is taken that day",
    async () => {
      const clock = handClock(NOON);
      const environment = { [PROPOSALS_VARIABLE]: ANSWER };
      const silent = ProjectConfigSchema.parse({ ...installed.project, environment });
      const improving = ProjectConfigSchema.parse({ ...silent, improve: {} });
      const onlyBroken = [expect.stringMatching(/^broken {2}parked: attempts_exhausted/)];
      const broken = requestOf("broken", {
        title: "Write a broken file",
        path: "bad.txt",
        content: "BROKEN",
      });

      const unread = { streams: onlyBroken, readings: ["daily readings: none"] };
      expect(await workOn(silent, clock, broken)).toEqual(unread);
      clock.advance(MS_PER_DAY);
      expect(await workOn(silent, clock)).toEqual(unread);
      expect(listRunsOfReader()).toEqual([]);

      const read = { streams: onlyBroken, readings: READING_SHOWN };
      expect(await workOn(improving, clock)).toEqual(read);
      expect(listRunsOfReader()).toHaveLength(1);

      clock.advance(MS_PER_HOUR);
      expect(await workOn(improving, clock)).toEqual(read);
      expect(listRunsOfReader()).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});
