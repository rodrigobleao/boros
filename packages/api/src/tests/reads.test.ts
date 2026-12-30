import {
  LookSchema,
  type Quotas,
  ServiceSchema,
  WorkReportSchema,
  WorkSummarySchema,
} from "@boros/application";
import { carryingAtMost, finding, openOwn, TEST_PROJECT } from "@boros/application/testing";
import { type Instant, InstantSchema, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { BoardSchema } from "../handlers.ts";
import { ProjectsSchema, QuotaSchema } from "../reads.ts";
import { type Served, serve } from "../testing/served.ts";
import { StreamViewSchema } from "../views.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const resetsAt = InstantSchema.parse(1_800_000_000_000);
const WINDOWS = [{ name: "5 hours", usedPercent: 41.6, resetsAt }, { name: "7 days" }];
const quotas: Quotas = { read: async (runtime) => (runtime === "fake" ? WINDOWS : undefined) };

let served: Served;
beforeEach(async () => {
  served = await serve({ quotas, commit: COMMIT, policy: carryingAtMost(1) });
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const steps = [{ title: "Add the search", instructions: "Expose GET /books?author=." }];

/** What the API answered to ana, read with the schema that the API promises. */
async function read<Value>(path: string, schema: z.ZodType<Value>): Promise<Value> {
  const response = await served.call("ana", "GET", path);
  expect(response.status).toBe(200);
  return schema.parse(await response.json());
}

describe("the projects of this boros", () => {
  it("are listed with what a screen draws with, in the order boros was given them", async () => {
    const { projects } = await read("/v1/projects", ProjectsSchema);
    expect(projects).toEqual([
      {
        id: "shop",
        organization: "acme",
        trunk: "main",
        followsRemote: false,
        gates: ["tests"],
        notices: true,
      },
      {
        id: "blog",
        organization: "acme",
        trunk: "main",
        followsRemote: true,
        gates: [],
        issues: { repository: "acme/blog", label: "boros" },
        checks: { repository: "acme/blog" },
        pullRequests: { repository: "acme/blog" },
        improve: { perDay: 1, open: 1, at: "07:00", zone: "UTC" },
        notices: true,
      },
    ]);
  });

  it("are listed with nothing of the machine: no folder, no program, no variable, no secret, no name of a person", async () => {
    const listed = await (await served.call("ana", "GET", "/v1/projects")).text();
    for (const kept of [
      "/repositories",
      "forge.example",
      "/opt/",
      "T0PS3CR3T",
      "NOTICE_KEY",
      "/var/",
      "ana-writes",
    ]) {
      expect(listed).not.toContain(kept);
    }
  });
});

describe("the quota of the runtimes", () => {
  it("says how much of the plan of each runtime of the policy is used", async () => {
    expect(await read("/v1/quota", QuotaSchema)).toEqual({
      runtimes: [{ runtime: "fake", kind: "read", windows: WINDOWS }],
    });
  });

  it("says so of a runtime with no quota that boros can read", async () => {
    const plain = await serve();
    try {
      const answered = await plain.call("ana", "GET", "/v1/quota");
      expect(QuotaSchema.parse(await answered.json())).toEqual({
        runtimes: [{ runtime: "fake", kind: "unreadable" }],
      });
    } finally {
      await plain.close();
    }
  });
});

describe("what this boros is", () => {
  it("says its code, since when it serves, what it is doing over all its projects and the bounds of its policy", async () => {
    const since = served.app.clock.now() - 1;
    await served.call("ana", "POST", `${shop}/requests`, { intent: "Sell books.", stream: "books", steps });
    await served.call("ana", "POST", "/v1/projects/blog/requests", {
      intent: "Write.",
      stream: "posts",
      steps,
    });
    await served.work();
    await served.call("ana", "POST", `${shop}/requests`, { intent: "Sell maps.", stream: "maps" });

    const service = await read("/v1/service", ServiceSchema);
    expect(service).toEqual({
      version: "0.5.0-test",
      commit: COMMIT,
      servingSince: since,
      at: expect.any(Number),
      projects: 2,
      underWay: 1,
      merged: 2,
      mergedOverHours: 24,
      policy: { maxConcurrentStreams: 2, autonomy: "T2" },
      troubles: [],
    });
    expect(service.at).toBeGreaterThan(service.servingSince);
  });

  it("says how long ago the last pass of the work ended, as the entry point tells it at each request", async () => {
    let ended: Instant | undefined;
    // The clock starts late enough that a pass can have ended a minute before it.
    const watched = await serve({ startMs: 1_000_000, lastPassEndedAt: () => ended });
    const service = async () =>
      ServiceSchema.parse(await (await watched.call("ana", "GET", "/v1/service")).json());
    try {
      expect(await service()).not.toHaveProperty("lastPassEndedMsAgo");
      ended = InstantSchema.parse(watched.app.clock.now() - 60_000);
      const first = await service();
      expect(first.lastPassEndedMsAgo).toBe(first.at - ended);
      expect(first.lastPassEndedMsAgo).toBeGreaterThanOrEqual(60_000);
      ended = InstantSchema.parse(first.at);
      const next = await service();
      expect(next.lastPassEndedMsAgo).toBe(next.at - first.at);
      expect(next.lastPassEndedMsAgo).toBeLessThan(60_000);
    } finally {
      await watched.close();
    }
  });

  it("names no commit when boros could not tell which one it runs", async () => {
    const plain = await serve();
    try {
      const answered = await (await plain.call("ana", "GET", "/v1/service")).json();
      expect(answered).not.toHaveProperty("commit");
      expect(ServiceSchema.parse(answered).version).toBe("0.5.0-test");
    } finally {
      await plain.close();
    }
  });
});

describe("what is read of this boros", () => {
  it.each(["/v1/projects", "/v1/quota", "/v1/service"])("is refused at %s without a token", async (path) => {
    const response = await served.call(undefined, "GET", path);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ type: "urn:boros:problem:unknown-caller" });
    expect((await served.call("ana", "POST", path, {})).status).toBe(405);
  });
});

describe("the streams of a project, as a board draws them", () => {
  it("have each a title, who asked, where it is, what it consumed and when, with no second call", async () => {
    const intent = "Let readers search the catalogue by author.\nBy title too, later.";
    await served.call("ana", "POST", `${shop}/requests`, { intent, stream: "search", steps });
    await openOwn(served.app, StreamIdSchema.parse("own"), ["Two steps failed at their first run."]);
    await served.call("aldo", "POST", "/v1/projects/blog/requests", { intent: "Write.", stream: "posts" });

    const board = await read(`${shop}/streams`, BoardSchema);
    expect(board.streams).toEqual([
      {
        id: "search",
        title: "Let readers search the catalogue by author.",
        askedBy: { kind: "person", id: "ana" },
        status: "ready",
        intent,
        step: 1,
        steps: 1,
        attempt: 1,
        sessions: 0,
        usage: expect.objectContaining({ costMicroUsd: 0 }),
        createdAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
      expect.objectContaining({
        id: "own",
        title: "Sell books",
        askedBy: { kind: "system" },
        status: "queued",
      }),
    ]);
    // One stream alone is the same card.
    expect(await read(`${shop}/streams/search`, StreamViewSchema)).toEqual(board.streams[0]);
    const theirs = await read("/v1/projects/blog/streams", BoardSchema);
    expect(theirs.streams.map((card) => [card.id, card.askedBy])).toEqual([
      ["posts", { kind: "person", id: "aldo" }],
    ]);
  });

  it("say why a stream is parked and where it stopped, and come with the cursor of the end of the log", async () => {
    const empty = await read(`${shop}/streams`, BoardSchema);
    expect(empty).toEqual({ cursor: 0, streams: [] });

    await served.call("ana", "POST", `${shop}/requests`, { intent: "Sell books.", stream: "books", steps });
    await served.call("ana", "POST", `${shop}/streams/books/cancel`, { why: "Dropped." });
    const board = await read(`${shop}/streams`, BoardSchema);
    // Two events were recorded: the stream was planned, and then parked.
    expect(board.cursor).toBe(2);
    expect(board.streams[0]).toMatchObject({
      status: "parked",
      reason: "cancelled",
      detail: "Dropped.",
      stoppedAt: "ready",
    });
  });
});

describe("the daily readings of the summary, as the API answers them", () => {
  it("are whole and as they were recorded, with what a terminal is spared", async () => {
    const signals = [
      { kind: "refused_test_file", streams: { count: 1, named: ["books"] }, path: "a.test.ts" },
    ];
    const reading = {
      kind: "read",
      since: 1_000,
      until: 2_000,
      known: 1,
      signals,
      findings: [finding({ streams: ["books"], signals, quote: "\u001b[2JThe disk is full." })],
      unexplained: signals,
    };
    const look = LookSchema.parse({
      run: "propose-2000-1",
      organization: TEST_PROJECT.organization,
      project: TEST_PROJECT.id,
      recordedAt: served.app.clock.now(),
      usage: NO_USAGE,
      ending: "answered",
      opened: [],
      reading,
    });
    await served.app.store.transaction((tx) => tx.recordLook(look));
    const summary = await read(`${shop}/summary`, WorkSummarySchema);
    expect(summary.readings).toEqual([reading]);
  });
});

describe("a request that was divided, as the API answers it", () => {
  const parts = ["shop-1", "shop-2", "shop-3"];
  const division = { stream: "shop", intent: "Sell books.", parts };
  const threeSteps = ["the model", "the endpoint", "the page"].map((title) => ({
    title,
    instructions: `Add ${title}.`,
  }));

  async function expectAnswersToTellOfDivision(underWay: number, merged: number): Promise<void> {
    const { streams } = await read(`${shop}/streams`, BoardSchema);
    expect(streams.map(({ id }) => id)).toEqual(["shop", ...parts]);
    const original = await read(`${shop}/streams/shop`, StreamViewSchema);
    expect(original).toEqual(streams[0]);
    expect(original).toMatchObject({ status: "divided", parts });
    expect(original).not.toHaveProperty("commit");
    expect(original).not.toHaveProperty("reason");
    expect(streams.map(({ part }) => part)).toEqual([
      undefined,
      ...parts.map((_name, index) => ({ original: "shop", number: index + 1, count: 3 })),
    ]);
    const summary = await read(`${shop}/summary`, WorkSummarySchema);
    expect(summary.divided).toMatchObject([division]);
    expect(summary.stopped).toEqual([]);
    const report = await read(`${shop}/report`, WorkReportSchema);
    expect(report).toMatchObject({ streams: 4, merged, open: underWay, divided: 1, parked: {} });
    expect(await read("/v1/service", ServiceSchema)).toMatchObject({ underWay, merged });
  }

  it("says so with the names of its parts, while they are under way and once they merged", async () => {
    const request = { intent: "Sell books.", stream: "shop", steps: threeSteps };
    expect((await served.call("ana", "POST", `${shop}/requests`, request)).status).toBe(202);
    await expectAnswersToTellOfDivision(3, 0);
    await served.work();
    await expectAnswersToTellOfDivision(0, 3);
  });
});
