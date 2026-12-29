import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Served, serve } from "../testing/served.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;
const request = { intent: "Let readers search the catalogue by author.", stream: "search" };

/** What a request that cannot be served is answered with: its status, its media type and its document. */
async function problemOf(response: Response | Promise<Response>) {
  const answered = await response;
  return {
    status: answered.status,
    media: answered.headers.get("content-type"),
    document: await answered.json(),
  };
}

const told = (status: number, kind: string, title: string, detail: string) => ({
  status,
  media: "application/problem+json; charset=utf-8",
  document: { type: `urn:boros:problem:${kind}`, title, status, detail },
});

describe("a request that cannot be served", () => {
  it("is told who is not known", async () => {
    expect(await problemOf(served.call(undefined, "GET", `${shop}/streams`))).toEqual(
      told(401, "unknown-caller", "Who is asking is not known", "Send a token of boros as a bearer token."),
    );
  });

  it("is told what is not there, and that a path does not take a method", async () => {
    expect(await problemOf(served.call("ana", "GET", `${shop}/streams/none`))).toEqual(
      told(404, "not-found", "Not found", "There is no stream here."),
    );
    expect(await problemOf(served.call("ana", "DELETE", `${shop}/streams`))).toEqual(
      told(405, "method-not-allowed", "The method is not allowed", "This path does not take this method."),
    );
  });

  it("is told that it cannot be read, that it is not JSON, and that it is too large", async () => {
    expect(await problemOf(served.call("ana", "POST", `${shop}/requests`, "{ not json"))).toEqual(
      told(400, "unreadable-request", "The request cannot be read", "The body is not JSON."),
    );
    const asText = fetch(`${served.url}${shop}/requests`, {
      method: "POST",
      headers: { authorization: `Bearer ${served.tokens.ana}`, "content-type": "text/plain" },
      body: JSON.stringify(request),
    });
    expect(await problemOf(asText)).toEqual(
      told(415, "not-json", "The request is not JSON", "Send the body as application/json."),
    );
    const huge = { intent: "x", steps: [{ title: "t", instructions: "y".repeat(1_100_000) }] };
    expect(await problemOf(served.call("ana", "POST", `${shop}/requests`, huge))).toEqual(
      told(413, "too-large", "The request is too large", "A request for work is at most one megabyte."),
    );
  });

  it("is told that it conflicts with what exists, when asking and when steering", async () => {
    await served.call("ana", "POST", `${shop}/requests`, request);
    expect(await problemOf(served.call("ana", "POST", `${shop}/requests`, request))).toEqual(
      told(
        409,
        "conflict",
        "The request conflicts with what exists",
        "There is already a stream named search. Choose another name, or leave the name out.",
      ),
    );
    expect(await problemOf(served.call("ana", "POST", `${shop}/streams/search/resume`))).toEqual(
      told(
        409,
        "conflict",
        "The request conflicts with what exists",
        "The stream is not waiting for this. It is queued.",
      ),
    );
  });

  it("is told that boros failed, and nothing of why", async () => {
    served.app.store.transaction = () => Promise.reject(new Error("the disk at /var/lib/boros is full"));
    expect(await problemOf(served.call("ana", "GET", `${shop}/streams`))).toEqual(
      told(500, "boros-failed", "boros failed", "The request could not be served. Nothing was recorded."),
    );
  });
});

describe("a page of another origin", () => {
  it("is given no leave to call the API, and no cookie: its asking for one is refused like any other method", async () => {
    const origin = { origin: "https://elsewhere.example" };
    const read = await served.call("ana", "GET", `${shop}/streams`, undefined, origin);
    expect(read.status).toBe(200);
    const asked = await fetch(`${served.url}${shop}/requests`, {
      method: "OPTIONS",
      headers: { ...origin, "access-control-request-method": "POST" },
    });
    expect(asked.status).toBe(405);
    for (const response of [read, asked]) {
      const names = [...response.headers.keys()];
      expect(names.filter((name) => name.startsWith("access-control-"))).toEqual([]);
      expect(names).not.toContain("set-cookie");
    }
  });
});
