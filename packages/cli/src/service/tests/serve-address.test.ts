import { isIP } from "node:net";
import { describe, expect, it } from "vitest";
import { addressOf, DEFAULT_LISTEN, urlAt } from "../serve.ts";

describe("the address that the API listens on", () => {
  it("is a host and a port, and the port may be the one the system chooses", () => {
    expect(addressOf("127.0.0.1:8787")).toEqual({ host: "127.0.0.1", port: 8787 });
    expect(addressOf("localhost:0")).toEqual({ host: "localhost", port: 0 });
    expect(addressOf(DEFAULT_LISTEN)).toEqual({ host: "127.0.0.1", port: 8787 });
  });

  it("keeps the colons of a host that has them, without its brackets, which Node would look up as a name", () => {
    expect(addressOf("[::1]:9000")).toEqual({ host: "::1", port: 9000 });
    expect(isIP(addressOf("[::1]:9000").host)).toBe(6);
  });

  it("has a port up to the last one there is", () => {
    expect(addressOf("localhost:65535")).toEqual({ host: "localhost", port: 65_535 });
  });

  it("is refused, with what one looks like, when the host or the port is missing or the port is no port", () => {
    const refusal = `The address to listen on is a host and a port, as in ${DEFAULT_LISTEN}.`;
    for (const wrong of [
      "nowhere",
      ":8787",
      "localhost:http",
      "localhost:80.5",
      "localhost:-1",
      "localhost:65536",
      "8787",
    ]) {
      expect(() => addressOf(wrong), wrong).toThrow(new Error(refusal));
    }
  });

  it("is refused, naming the host and what it may name instead, when the host is not this machine", () => {
    for (const host of ["0.0.0.0", "[::]", "192.168.1.10", "example.com", "localhost.example.com"]) {
      expect(() => addressOf(`${host}:8787`), host).toThrow(
        new Error(
          `boros listens only on this machine, and ${host} is not it: name localhost, an address in 127.0.0.0/8 or [::1], as in ${DEFAULT_LISTEN}.`,
        ),
      );
    }
  });

  it("takes every way of naming this machine, in any case", () => {
    expect(addressOf("LocalHost:8787")).toEqual({ host: "LocalHost", port: 8787 });
    expect(addressOf("127.10.20.30:8787")).toEqual({ host: "127.10.20.30", port: 8787 });
    expect(addressOf("::1:8787")).toEqual({ host: "::1", port: 8787 });
  });
});

describe("the URL that boros says it listens on", () => {
  it("is one that a client can open, for every way of naming this machine", () => {
    for (const listen of ["127.0.0.1:8787", "localhost:8787", "[::1]:8787"]) {
      const { host, port } = addressOf(listen);
      expect(urlAt(host, port)).toBe(`http://${listen}`);
      expect(new URL(urlAt(host, port)).host).toBe(listen);
    }
    const bare = addressOf("::1:8787");
    expect(urlAt(bare.host, bare.port)).toBe("http://[::1]:8787");
  });
});
