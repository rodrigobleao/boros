import { realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import type { SandboxPolicy } from "../sandbox/policy";
import { connectTarget, hostAllowed } from "./acp/proxy";
import { acpProfile, agentWritable, proxyEnv } from "./acp/sandbox";

const policy = (over: Partial<SandboxPolicy> = {}): SandboxPolicy => ({
  writable: ["/work"],
  readable: ["/work"],
  deniedReads: ["/Users/me/.ssh"],
  allowedDomains: ["registry.npmjs.org"],
  allowedCommands: [],
  allowCommands: true,
  env: {},
  ...over,
});

describe("ACP Seatbelt profile", () => {
  it("allows writes only to the given folders and denies the policy's reads", () => {
    const p = acpProfile(policy(), ["/work", "/state"]);
    expect(p).toContain("(deny file-write*)");
    expect(p).toContain('(subpath "/work") (subpath "/state")');
    expect(p).toContain('(deny file-read* file-write* (subpath "/Users/me/.ssh"))');
  });

  it("allows no network but the loopback, where the domain proxy listens", () => {
    const p = acpProfile(policy(), []);
    expect(p).toContain("(deny network-outbound)");
    expect(p).toContain('(allow network-outbound (remote ip "localhost:*"))');
    expect(p.indexOf("(deny network-outbound)")).toBeLessThan(p.indexOf("(allow network-outbound"));
  });

  it("lets the agent write its state folders and its session temp folder, read-only sessions included", () => {
    const state = realpathSync(tempDir("acp-state"));
    const temp = realpathSync(tempDir("acp-temp"));
    const created = join(state, "new");
    expect(
      agentWritable(policy({ writable: [], env: { TMPDIR: temp } }), { stateDirs: [state, created] }),
    ).toEqual([state, created, temp]);
  });

  it("points every proxy variable at the local proxy and keeps the loopback direct", () => {
    const env = proxyEnv(4321);
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "https_proxy"])
      expect(env[name]).toBe("http://127.0.0.1:4321");
    expect(env.NO_PROXY).toContain("127.0.0.1");
  });
});

describe("ACP domain proxy rules", () => {
  it("allows a listed domain and its subdomains", () => {
    expect(hostAllowed("api.openai.com", ["openai.com"])).toBe(true);
    expect(hostAllowed("OpenAI.com.", ["openai.com"])).toBe(true);
  });

  it("refuses other domains, look-alikes included", () => {
    expect(hostAllowed("example.com", ["openai.com"])).toBe(false);
    expect(hostAllowed("evilopenai.com", ["openai.com"])).toBe(false);
    expect(hostAllowed("openai.com.evil.net", ["openai.com"])).toBe(false);
    expect(hostAllowed("", ["openai.com"])).toBe(false);
  });

  it("matches only subdomains for a wildcard entry", () => {
    expect(hostAllowed("a.example.org", ["*.example.org"])).toBe(true);
    expect(hostAllowed("example.org", ["*.example.org"])).toBe(false);
  });

  it("reads CONNECT targets and refuses malformed ones", () => {
    expect(connectTarget("api.openai.com:443")).toEqual({ host: "api.openai.com", port: 443 });
    expect(connectTarget("[::1]:8080")).toEqual({ host: "::1", port: 8080 });
    expect(connectTarget("api.openai.com")).toBeNull();
    expect(connectTarget("host:99999")).toBeNull();
  });
});
