import { describe, expect, it } from "vitest";
import { addressOf, DEFAULT_LISTEN } from "./serve.ts";

describe("the address that the API listens on", () => {
  it("is a host and a port, and the port may be the one the system chooses", () => {
    expect(addressOf("127.0.0.1:8787")).toEqual({ host: "127.0.0.1", port: 8787 });
    expect(addressOf("localhost:0")).toEqual({ host: "localhost", port: 0 });
    expect(addressOf(DEFAULT_LISTEN)).toEqual({ host: "127.0.0.1", port: 8787 });
  });

  it("keeps the colons of a host that has them: the port comes after the last one", () => {
    expect(addressOf("[::1]:9000")).toEqual({ host: "[::1]", port: 9000 });
  });

  it("is refused, with what one looks like, when the host or the port is missing or the port is no port", () => {
    const refusal = `The address to listen on is a host and a port, as in ${DEFAULT_LISTEN}.`;
    for (const wrong of ["nowhere", ":8787", "localhost:http", "localhost:80.5", "localhost:-1", "8787"]) {
      expect(() => addressOf(wrong), wrong).toThrow(new Error(refusal));
    }
  });
});
