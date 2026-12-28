import type { Application } from "@boros/application";
import { CommitIdSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, RequestSchema, submit, tell, work } from "../commands/commands.ts";
import { compose } from "../commands/compose.ts";
import {
  installTestProject,
  requestOf,
  scenarioSettings,
  type TestInstallation,
} from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;

let installed: TestInstallation;
let app: Application;
beforeEach(async () => {
  installed = await installTestProject();
  const settings = scenarioSettings({
    routes: { implement: { runtime: "scripted" }, review: { runtime: "scripted" } },
    isolation: { gates: "open" },
    effectTries: { firstPauseSeconds: 0 },
  });
  app = compose({ ...installed, settings });
});
afterEach(async () => {
  await app.store.close();
  installed.remove();
});

const lower = StreamIdSchema.parse("lower");

const lowerThePrice = RequestSchema.parse({
  stream: lower,
  intent: "Sell books for less.",
  autonomy: "T0",
  steps: [
    {
      title: "Lower the price",
      script: {
        actions: [
          { kind: "write", path: "prices.txt", content: "8\n" },
          { kind: "write", path: "src/discount.ts", content: "export const discount = 2;\n" },
        ],
      },
    },
  ],
});

const raiseThePrice = requestOf("raise", {
  title: "Raise the price",
  path: "prices.txt",
  content: "12\n",
});

async function eventsOf(stream: StreamId) {
  const history = await app.store.transaction((tx) => tx.eventsOf(stream));
  return history.map((event) => event.body);
}

async function letInWhatStreamKeeps(stream: StreamId): Promise<void> {
  const head = CommitIdSchema.parse(await commitAt(installed.project.repository, `boros/${stream}`));
  const answer = await tell(app, installed.project, stream, { type: "AuthorizeStream", head });
  expect(answer).toMatchObject({ kind: "accepted" });
  await work(app, installed.dataDir);
}

describe("two streams that left the same trunk and change the same line, with real git and a real database", () => {
  it(
    "leave in the log of the one that the trunk refused the file that clashed, and it is then retried and enters",
    async () => {
      const { project, dataDir } = installed;
      const trunkOfBoth = await commitAt(project.repository, "main");
      await submit(app, project, lowerThePrice);
      await work(app, dataDir);
      expect(await overview(app)).toEqual([
        expect.stringMatching(/^lower {2}parked: needs_authorization\. /),
      ]);
      expect(await commitAt(project.repository, "main")).toBe(trunkOfBoth);
      await submit(app, project, raiseThePrice);
      await work(app, dataDir);
      expect(await commitAt(project.repository, "main~1")).toBe(trunkOfBoth);
      expect(await commitAt(project.repository, "boros/lower~1")).toBe(trunkOfBoth);
      const before = (await eventsOf(lower)).length;

      await letInWhatStreamKeeps(lower);
      const since = (await eventsOf(lower)).slice(before);
      expect(since.filter((event) => event.type === "StepRetryGranted")).toEqual([
        {
          type: "StepRetryGranted",
          step: 0,
          attempt: 2,
          feedback: { kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } },
          rescue: false,
          clean: false,
          newSession: false,
        },
      ]);
      expect(since.map((event) => event.type)).toEqual([
        "StreamAuthorized",
        "StepRetryGranted",
        "RunStarted",
        "RunSucceeded",
        "GatesPassed",
        "StepSealed",
        "ChangeAssessed",
        "ReviewPassed",
        "AuthorizationHeld",
        "StreamMerged",
      ]);
      expect(await overview(app)).toEqual([
        expect.stringMatching(/^lower {2}merged at /),
        expect.stringMatching(/^raise {2}merged at /),
      ]);
      expect(await fileAt(project.repository, "main", "prices.txt")).toBe("8");
      expect(await fileAt(project.repository, "main~1", "prices.txt")).toBe("12");
    },
    TIMEOUT_MS,
  );
});
