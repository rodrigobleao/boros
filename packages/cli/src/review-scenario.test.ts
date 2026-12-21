import type { Application } from "@boros/application";
import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { commitAt, fileAt, messageAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { settingsFrom } from "./settings.ts";
import { installTestProject, requestOf, type TestInstallation } from "./testing/installation.ts";

/** These tests run real git, a real database and real commands. Each one may take a few seconds. */
const TIMEOUT_MS = 30_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

/** The settings of the tests, with the reviewer of the scripted runtime that the test names. */
function reviewedBy(reviewer?: string) {
  const review = { runtime: "scripted", ...(reviewer === undefined ? {} : { model: reviewer }) };
  return settingsFrom({
    routes: { implement: { runtime: "scripted" }, review },
    isolation: { gates: "open" },
  });
}

/** A change to what the project depends on, which the usual policy sends to a review. */
const dependencies = requestOf("deps", {
  title: "Add the manifest",
  path: "package.json",
  content: '{ "name": "shop" }\n',
});

/** Delivers a request under the given settings, and answers the overview and what happened to its stream. */
async function deliver(request: ReturnType<typeof requestOf>, settings = reviewedBy()) {
  const app = compose({ ...installed, settings });
  try {
    const { stream } = submit(app, installed.project, request);
    await work(app, installed.dataDir);
    const events = app.store.transaction((tx) => tx.eventsOf(stream).map((event) => event.body));
    return { lines: overview(app), events, types: events.map((event) => event.type) };
  } finally {
    app.store.close();
  }
}

describe("a change that the policy wants reviewed, with real git and a real database", () => {
  it(
    "is assessed, read by the reviewer and then taken into the trunk, in a commit that says who wrote it",
    async () => {
      const { lines, events, types } = await deliver(dependencies);
      const { repository } = installed.project;

      expect(types).toEqual([
        "StreamPlanned",
        "RunStarted",
        "RunSucceeded",
        "GatesPassed",
        "StepSealed",
        "ChangeAssessed",
        "ReviewPassed",
        "StreamMerged",
      ]);
      expect(events.find((event) => event.type === "ChangeAssessed")).toMatchObject({
        tier: "T2",
        because: "package.json is T2.",
        files: 1,
        lines: 1,
        reviewer: { runtime: "scripted" },
      });
      expect(lines).toEqual([expect.stringMatching(/^deps {2}merged at [0-9a-f]{10} /)]);
      expect(await fileAt(repository, "main", "package.json")).toBe('{ "name": "shop" }');
      expect(await messageAt(repository, "main")).toBe(
        "Add the manifest\n\nBoros-Run: deps step 0 attempt 1\nBoros-Model: scripted",
      );
    },
    TIMEOUT_MS,
  );

  it(
    "goes back to its author when the reviewer finds a problem, and enters the trunk once it is read again",
    async () => {
      const { lines, types } = await deliver(dependencies, reviewedBy("reject-once"));

      expect(types.filter((type) => type.startsWith("Review"))).toEqual(["ReviewRejected", "ReviewPassed"]);
      expect(types.filter((type) => type === "RunStarted")).toHaveLength(2);
      expect(lines).toEqual([expect.stringMatching(/^deps {2}merged at [0-9a-f]{10} {2}\(2 runs, /)]);
    },
    TIMEOUT_MS,
  );

  it(
    "is parked, with the trunk untouched and its work on its branch, when the reviews keep finding problems",
    async () => {
      const { repository } = installed.project;
      const trunkBefore = await commitAt(repository, "main");
      const { lines, types } = await deliver(dependencies, reviewedBy("reject"));

      expect(types.filter((type) => type === "ReviewRejected")).toHaveLength(2);
      expect(lines).toEqual([
        expect.stringMatching(
          /^deps {2}parked: review_not_converging\. The review still finds problems\. The first one: The scripted reviewer was told to find a problem\./,
        ),
      ]);
      expect(await commitAt(repository, "main")).toBe(trunkBefore);
      expect(await fileAt(repository, "boros/deps", "package.json")).toBe('{ "name": "shop" }');
    },
    TIMEOUT_MS,
  );
});

describe("a change above what boros takes into the trunk by itself", () => {
  it(
    "is done, kept on its branch and parked, and no reviewer is asked",
    async () => {
      const { repository } = installed.project;
      const trunkBefore = await commitAt(repository, "main");
      const secret = requestOf("secret", {
        title: "Add the settings of production",
        path: ".env.production",
        content: "TOKEN=abc\n",
      });
      const { lines, types } = await deliver(secret);

      expect(types.slice(-2)).toEqual(["ChangeAssessed", "StreamParked"]);
      expect(lines).toEqual([
        expect.stringMatching(
          /^secret {2}parked: needs_authorization\. The change is T3, above the T2 that enters the trunk without authorization\. \.env\.production is T3\./,
        ),
      ]);
      expect(await commitAt(repository, "main")).toBe(trunkBefore);
      expect(await fileAt(repository, "boros/secret", ".env.production")).toBe("TOKEN=abc");
      const pending = compose(installed);
      try {
        expect(pending.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
      } finally {
        pending.store.close();
      }
    },
    TIMEOUT_MS,
  );
});

/** The same application, with a reviewer that is out of quota until an instant far away. */
function withoutReviewer(app: Application): Application {
  const until = InstantSchema.parse(Date.UTC(2099, 0, 1));
  const refusal = { ending: { kind: "postponed", why: "out of quota", until }, usage: NO_USAGE } as const;
  return {
    ...app,
    runtime: {
      resume: (run) => app.runtime.resume(run),
      start: (request) =>
        request.purpose === "review" ? Promise.resolve(refusal) : app.runtime.start(request),
    },
  };
}

describe("a change whose reviewer cannot take the work", () => {
  it(
    "waits for the reviewer with its work done, and says so in the overview",
    async () => {
      const real = compose({ ...installed, settings: reviewedBy() });
      const app = withoutReviewer(real);
      try {
        const trunkBefore = await commitAt(installed.project.repository, "main");
        submit(app, installed.project, dependencies);
        await work(app, installed.dataDir);

        expect(overview(app)).toEqual([
          expect.stringMatching(
            /^deps {2}reviewing, round 1, tier T2, waiting for scripted until 2099-01-01T00:00:00\.000Z: out of quota {2}\(1 run, /,
          ),
        ]);
        expect(await commitAt(installed.project.repository, "main")).toBe(trunkBefore);
      } finally {
        real.store.close();
      }
    },
    TIMEOUT_MS,
  );
});
