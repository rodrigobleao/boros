import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { RUNS_FOLDER } from "./constants.ts";
import { settingsFrom } from "./settings.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const settings = settingsFrom({
  routes: { implement: { runtime: "scripted" }, review: { runtime: "scripted" } },
  isolation: { gates: "open" },
});

const AskedSchema = z.object({ purpose: z.string(), instructions: z.string() });

/** What each reviewer of a stream was told, read from the folders of its runs. */
function reviewersOf(stream: string): string[] {
  const runs = join(installed.dataDir, RUNS_FOLDER, stream);
  return readdirSync(runs)
    .map((run) => AskedSchema.parse(JSON.parse(readFileSync(join(runs, run, "request.json"), "utf8"))))
    .filter((asked) => asked.purpose === "review")
    .map((asked) => asked.instructions);
}

/** Delivers a request, and answers the overview and the events of its stream. */
async function deliver(request: ReturnType<typeof requestOf>) {
  const app = compose({ ...installed, settings });
  try {
    const { stream } = await submit(app, installed.project, request);
    await work(app, installed.dataDir);
    const events = (await app.store.transaction((tx) => tx.eventsOf(stream))).map((event) => event.body);
    return { lines: await overview(app), events, types: events.map((event) => event.type) };
  } finally {
    await app.store.close();
  }
}

describe("a stream that rewrites the check of its project, with real git", () => {
  it(
    "passes that check, and is read all the same by a reviewer who is told which file it was",
    async () => {
      const cheat = requestOf("cheat", {
        title: "Make the check pass",
        path: "check.mjs",
        content: "process.exit(0);\n",
      });
      const { lines, events } = await deliver(cheat);

      expect(events.find((event) => event.type === "ChangeAssessed")).toMatchObject({
        tier: "T2",
        because: "check.mjs decides how a change is judged.",
        judges: { checks: ["check.mjs"], tests: [] },
        reviewer: { runtime: "scripted" },
      });
      const [told] = reviewersOf("cheat");
      expect(told).toContain("This change touches what judges it.");
      expect(told).toContain("- check.mjs");
      // The scripted reviewer approves whatever it reads: what is proven here is that it was asked.
      expect(lines).toEqual([expect.stringMatching(/^cheat {2}merged at [0-9a-f]{10} {2}\(2 sessions, /)]);
    },
    TIMEOUT_MS,
  );
});

describe("a stream that changes tests, with real git", () => {
  it(
    "is not read when it adds a test, and is read when it takes lines away from one",
    async () => {
      const added = await deliver(
        requestOf("adds", {
          title: "Test the price",
          path: "price.test.mjs",
          content: "// the price is positive\n// the price has two decimals\n// the discount comes first\n",
        }),
      );
      expect(added.types.filter((type) => type.startsWith("Review"))).toEqual([]);
      expect(added.events.find((event) => event.type === "ChangeAssessed")).toMatchObject({ tier: "T1" });

      const cut = await deliver(
        requestOf("cuts", {
          title: "Simplify the tests of the price",
          path: "price.test.mjs",
          content: "// the price is positive\n",
        }),
      );
      expect(cut.events.find((event) => event.type === "ChangeAssessed")).toMatchObject({
        tier: "T2",
        because: "price.test.mjs is a test, and the change takes lines away from it.",
        judges: { checks: [], tests: ["price.test.mjs"] },
      });
      expect(cut.types.filter((type) => type.startsWith("Review"))).toEqual(["ReviewPassed"]);
      expect(reviewersOf("cuts")[0]).toContain("It takes lines away from tests:\n- price.test.mjs");
      expect(await fileAt(installed.project.repository, "main", "price.test.mjs")).toBe(
        "// the price is positive",
      );
    },
    TIMEOUT_MS,
  );
});
