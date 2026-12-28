import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isThisMachine } from "../this-machine.ts";

const octet = fc.integer({ min: 0, max: 255 });
const loopbackIpv4 = fc.tuple(octet, octet, octet).map((parts) => `127.${parts.join(".")}`);
const loopback = fc.oneof(
  fc.mixedCase(fc.constant("localhost")),
  loopbackIpv4,
  fc.constantFrom("::1", "[::1]"),
);

const otherIpv4 = fc
  .tuple(
    octet.filter((first) => first !== 127),
    octet,
    octet,
    octet,
  )
  .map((parts) => parts.join("."));
const otherName = fc
  .stringMatching(/^[a-z0-9][a-z0-9.-]{0,30}$/)
  .filter((name) => name.toLowerCase() !== "localhost" && !/^127\./.test(name));
const otherIpv6 = fc.ipV6().filter((address) => address !== "::1");
const elsewhere = fc.oneof(
  otherIpv4,
  otherName,
  otherIpv6,
  otherIpv6.map((address) => `[${address}]`),
  fc.constantFrom("0.0.0.0", "::", "[::]"),
);

describe("whether a host is this machine", () => {
  it("is so for localhost in any case, every address of 127.0.0.0/8 and ::1", async () => {
    await fc.assert(fc.property(loopback, (host) => isThisMachine(host)));
  });

  it("is not so for any other address or name", async () => {
    await fc.assert(fc.property(elsewhere, (host) => !isThisMachine(host)));
  });

  it.each([
    "127.0.0.1",
    "127.255.255.255",
    "127.0.0.0",
    "127.1.2.3",
    "127.100.200.250",
    "LocalHost",
    "LOCALHOST",
    "::1",
    "[::1]",
  ])("is so for %s", (host) => {
    expect(isThisMachine(host)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "::",
    "[::]",
    "",
    "192.168.1.10",
    "10.0.0.1",
    "128.0.0.1",
    "126.0.0.1",
    "127.0.0.256",
    "127.0.0.1.example.com",
    "x127.0.0.1",
    "127.0.0",
    "127.0.0.1.1",
    "127.01.0.1",
    "127.0.0.01",
    "localhost.",
    "localhost.example.com",
    "mylocalhost",
    "::ffff:127.0.0.1",
    "[::1",
    "::1]",
    "example.com",
  ])("is not so for %j", (host) => {
    expect(isThisMachine(host)).toBe(false);
  });
});
