import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RecordedTroubles, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOCK } from "../../commands/compose.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type Serving, serve } from "../serve.ts";

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-"));
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

describe("a boros that serves and has nothing left to do", () => {
  it("looks for the workspaces to shelve of its projects", async () => {
    const troubles = new RecordedTroubles();
    const about = `the workspaces of the project ${TEST_PROJECT.id}`;
    serving = await serve(
      testApplication({ clock: CLOCK, troubles }),
      dataDir,
      { tokens: [] },
      "127.0.0.1:0",
    );
    await waitOnTheClockUntil(() => troubles.told.some((telling) => telling.about === about));

    expect(troubles.told.filter((telling) => telling.about === about)).toEqual([{ about, wrong: [] }]);
  });
});
