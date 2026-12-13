import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { httpHealthClient, parseHealth } from "./health";
import { tempDir } from "./test-support";

const REPORT = {
  contract: 1,
  heart: { version: "1.4.0", commit: "abc" },
  uptimeSeconds: 120,
  lastTickAt: "2026-12-09T10:00:00.000Z",
  database: { writable: true, error: null },
  update: { state: "idle", drainDeadline: null },
  runningCards: 2,
  addedLater: { ignored: true },
};

function tokenFile(): string {
  const file = join(tempDir("health"), "cli-token");
  writeFileSync(file, `${"a".repeat(64)}\n`);
  return file;
}

describe("parseHealth", () => {
  it("reads the fields of contract version 1 and ignores unknown ones", () => {
    expect(parseHealth(REPORT)).toEqual({
      ok: true,
      facts: {
        version: "1.4.0",
        uptimeSeconds: 120,
        lastTickAt: "2026-12-09T10:00:00.000Z",
        runningCards: 2,
        update: { state: "idle", drainDeadline: null },
        database: { writable: true, error: null },
      },
    });
  });

  it("reads a database the heart could not write to", () => {
    const report = {
      ...REPORT,
      database: { writable: false, error: "SQLITE_CORRUPT: database disk image is malformed" },
    };
    expect(parseHealth(report)).toMatchObject({
      ok: true,
      facts: { database: { writable: false, error: "SQLITE_CORRUPT: database disk image is malformed" } },
    });
  });

  it("reads a report without the database probe as writable", () => {
    const { database: _, ...early } = REPORT;
    expect(parseHealth(early)).toMatchObject({
      ok: true,
      facts: { database: { writable: true, error: null } },
    });
  });

  it("rejects another contract version", () => {
    expect(parseHealth({ ...REPORT, contract: 2 })).toMatchObject({ ok: false });
  });

  it("rejects a report without a valid update state", () => {
    expect(parseHealth({ ...REPORT, update: { state: "busy" } })).toMatchObject({ ok: false });
  });
});

describe("httpHealthClient", () => {
  it("sends the CLI bearer token", async () => {
    let auth = "";
    const client = httpHealthClient({
      url: "http://127.0.0.1:7414/api/health",
      tokenFile: tokenFile(),
      fetch: async (_url, init) => {
        auth = new Headers(init?.headers).get("authorization") ?? "";
        return Response.json(REPORT);
      },
    });
    expect(await client()).toMatchObject({ ok: true });
    expect(auth).toBe(`Bearer ${"a".repeat(64)}`);
  });

  it("reports a heart that does not answer within the timeout", async () => {
    const client = httpHealthClient({
      url: "http://127.0.0.1:7414/api/health",
      tokenFile: tokenFile(),
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    });
    expect(await client()).toEqual({
      ok: false,
      error: "the health endpoint did not answer within 0.02 seconds",
    });
  });

  it("reports an error status", async () => {
    const client = httpHealthClient({
      url: "http://127.0.0.1:7414/api/health",
      tokenFile: tokenFile(),
      fetch: async () => new Response("no", { status: 401 }),
    });
    expect(await client()).toEqual({ ok: false, error: "the health endpoint answered HTTP 401" });
  });

  it("reports a missing token without calling the heart", async () => {
    let called = false;
    const client = httpHealthClient({
      url: "http://127.0.0.1:7414/api/health",
      tokenFile: join(tempDir("health"), "missing"),
      fetch: async () => {
        called = true;
        return Response.json(REPORT);
      },
    });
    expect(await client()).toMatchObject({ ok: false, error: expect.stringMatching(/^no CLI token/) });
    expect(called).toBe(false);
  });
});
