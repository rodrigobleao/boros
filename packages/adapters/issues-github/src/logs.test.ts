import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_LOG } from "./log-tail.ts";
import { fetchLogOfActionsJob } from "./logs.ts";
import { API, encoded, REACH } from "./testing/log-reading.ts";

afterEach(() => vi.unstubAllGlobals());

describe("the log of a check, as GitHub hands it over", () => {
  it("is nothing when GitHub points to no log, the log is not there, or nothing answers", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    expect(await fetchLogOfActionsJob(REACH, "shop/books", 7)).toEqual(NO_LOG);

    vi.stubGlobal("fetch", async (address: unknown) =>
      String(address).endsWith("/logs")
        ? new Response(null, { status: 302, headers: { location: "/blob/7" } })
        : new Response("a log that is not there", { status: 404 }),
    );
    expect(await fetchLogOfActionsJob(REACH, "shop/books", 7)).toEqual(NO_LOG);

    vi.stubGlobal("fetch", async () => Promise.reject(new Error("no network")));
    expect(await fetchLogOfActionsJob(REACH, "shop/books", 7)).toEqual(NO_LOG);
  });

  it("is nothing when GitHub points to an address that is reached another way than the API is", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (address: unknown) => {
      asked.push(String(address));
      return String(address).endsWith("/logs")
        ? new Response(null, { status: 302, headers: { location: "http://logs.example/blob/7" } })
        : new Response("##[error]a log that is served all the same\n", { status: 200 });
    });
    expect(await fetchLogOfActionsJob(REACH, "shop/books", 7)).toEqual(NO_LOG);
    expect(asked).toEqual([`${API}/repos/shop/books/actions/jobs/7/logs`]);
  });

  it("is an empty log when GitHub sends no body", async () => {
    vi.stubGlobal("fetch", async (address: unknown) =>
      String(address).endsWith("/logs")
        ? new Response(null, { status: 302, headers: { location: "/blob/7" } })
        : new Response(null, { status: 200 }),
    );
    expect(await fetchLogOfActionsJob(REACH, "shop/books", 7)).toEqual(NO_LOG);
  });

  it("fails when what is being read fails, as reading it whole did", async () => {
    const broken = new Error("the connection was reset");
    vi.stubGlobal("fetch", async (address: unknown) => {
      if (String(address).endsWith("/logs"))
        return new Response(null, { status: 302, headers: { location: "/blob/7" } });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoded("a first line\n"));
          controller.error(broken);
        },
      });
      return new Response(body, { status: 200 });
    });
    await expect(fetchLogOfActionsJob(REACH, "shop/books", 7)).rejects.toBe(broken);
  });
});
