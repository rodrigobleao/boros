import { TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Addressed, type Answered, sendAddressedTo } from "../testing/addressed.ts";
import { type Served, serve } from "../testing/served.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const shop = `/v1/projects/${TEST_PROJECT.id}`;

/** A page of another site, whose own name was pointed at this machine, sends that name as the host. */
const ELSEWHERE = "rebound.example";

const misdirected = {
  status: 421,
  media: "application/problem+json; charset=utf-8",
  document: {
    type: "urn:boros:problem:misdirected-request",
    title: "The request is addressed to another host",
    status: 421,
    detail:
      "boros answers only requests addressed to this machine: localhost, an address in 127.0.0.0/8 or [::1].",
  },
};

function problemOf(answered: Answered) {
  return {
    status: answered.status,
    media: answered.headers["content-type"],
    document: JSON.parse(answered.text),
  };
}

const port = () => new URL(served.url).port;
const asAna = () => ({ authorization: `Bearer ${served.tokens.ana}` });

describe("a request that names another host", () => {
  it("is refused on the paths that anyone may read, with a token that works or with none", async () => {
    for (const path of ["/healthz", "/v1/openapi.json"]) {
      for (const headers of [asAna(), {}]) {
        const answered = await sendAddressedTo(served.url, { host: `${ELSEWHERE}:${port()}`, path, headers });
        expect(problemOf(answered)).toEqual(misdirected);
      }
    }
  });

  it("is refused with a token that works, on a path that takes one and on the live feed", async () => {
    for (const path of [`${shop}/streams`, `${shop}/feed`]) {
      const answered = await sendAddressedTo(served.url, {
        host: `${ELSEWHERE}:${port()}`,
        path,
        headers: asAna(),
      });
      expect(problemOf(answered)).toEqual(misdirected);
      expect(answered.headers["www-authenticate"]).toBeUndefined();
    }
    expect(served.failures).toEqual([]);
  });

  it("is refused before its path, its token or its body is looked at, and asks for nothing", async () => {
    const asJson = { ...asAna(), "content-type": "application/json" };
    const asked: Omit<Addressed, "host">[] = [
      { path: "/v1/nowhere", headers: asAna() },
      { path: `${shop}/streams` },
      { method: "POST", path: `${shop}/requests`, headers: asJson, body: "{ not json" },
      {
        method: "POST",
        path: `${shop}/requests`,
        headers: asJson,
        body: JSON.stringify({ intent: "Let readers search the catalogue by author.", stream: "search" }),
      },
    ];
    for (const each of asked) {
      const answered = await sendAddressedTo(served.url, { host: ELSEWHERE, ...each });
      expect(problemOf(answered)).toEqual(misdirected);
    }
    const streams = await served.call("ana", "GET", `${shop}/streams`);
    expect(await streams.json()).toMatchObject({ streams: [] });
    expect(served.woken()).toBe(0);
  });

  it("is refused when its name only starts like this machine, or has more after its port", async () => {
    for (const host of [`localhost.${ELSEWHERE}`, `127.0.0.1.${ELSEWHERE}:${port()}`, "localhost:8787:1"]) {
      const answered = await sendAddressedTo(served.url, { host, path: "/healthz" });
      expect(problemOf(answered)).toEqual(misdirected);
    }
  });

  it("refuses a request with no Host, or an empty one, the same way", async () => {
    for (const host of [undefined, ""]) {
      const answered = await sendAddressedTo(served.url, { host, path: `${shop}/streams`, headers: asAna() });
      expect(problemOf(answered)).toEqual(misdirected);
    }
    expect(served.failures).toEqual([]);
  });
});

describe("a request that names this machine", () => {
  it("is served as before, by name, by IPv4 and by IPv6, whatever its port, and with none", async () => {
    const hosts = [
      `localhost:${port()}`,
      `127.0.0.1:${port()}`,
      `[::1]:${port()}`,
      "127.0.0.1:1",
      "[::1]:8787",
      "LocalHost",
      "127.0.0.1",
      "[::1]",
    ];
    for (const host of hosts) {
      const health = await sendAddressedTo(served.url, { host, path: "/healthz" });
      expect({ host, status: health.status, body: JSON.parse(health.text) }).toEqual({
        host,
        status: 200,
        body: { status: "up" },
      });
      const streams = await sendAddressedTo(served.url, { host, path: `${shop}/streams`, headers: asAna() });
      expect({ host, status: streams.status }).toEqual({ host, status: 200 });
    }
  });

  it("is still asked for a token where a path takes one", async () => {
    const answered = await sendAddressedTo(served.url, {
      host: `localhost:${port()}`,
      path: `${shop}/streams`,
    });
    expect(answered.status).toBe(401);
  });
});
